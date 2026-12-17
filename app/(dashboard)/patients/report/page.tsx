'use client';

/**
 * Patient Case Report
 *
 * Preview of the printable case report plus a one-click "Save PDF" flow: the
 * native save dialog picks the location, then the Rust side (report.rs)
 * renders a styled PDF locally with krilla and writes it to disk. Nothing
 * leaves the device; the doctor sends the file to the patient themselves.
 *
 * Static-export friendly: reads patient id from ?id= query param.
 */

import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useState, useEffect, useMemo, Suspense } from 'react';
import { useTheme } from 'next-themes';
import { format } from 'date-fns';
import { invoke, Channel } from '@tauri-apps/api/core';
import { save } from '@tauri-apps/plugin-dialog';
import { ArrowLeft, FileDown, FileText, Filter, Loader2, Mail, Printer } from 'lucide-react';
import type { Patient } from '@/types/patient';
import { consentStatus, ConsentScopeLabels } from '@/types/patient';
import { BodyPartLabels, BODY_PARTS, bodyPartSurfaceLabel, type BodyPart, type Laterality, type Pinpoint } from '@/types/body-part';
import { BodyMapBadge } from '@/components/patient/body-map-badge';
import { PinMarker } from '@/components/patient/body-map-picker';
import { PartDetailDiagram, hasPartDetail } from '@/components/patient/part-detail-diagram';
import { patientService } from '@/lib/services/patient-service';
import { photoService } from '@/lib/services/photo-service';
import { auditService } from '@/lib/services/audit-service';
import { accessService } from '@/lib/services/access-service';
import { formatDateOfBirth } from '@/lib/utils/date-formatting';
import { orderReportPhotos } from '@/lib/utils/report-order';
import { applyTimelineFilter, isFilterActive, type TimelineFilter } from '@/lib/utils/timeline-filter';
import { downscaleImageDataUrl } from '@/lib/utils/downscale-image';
import { buildDefaultEmailDraft, type EmailDraft } from '@/lib/utils/report-email';
import { EmailComposeDialog } from '@/components/patient/email-compose-dialog';
import { useBranding } from '@/components/branding-boot';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';

interface ReportPhoto {
  id: string;
  url: string;
  path: string;
  capturedAt: Date;
  bodyPart: string;
  /** Raw enum key so the body-map diagram can highlight the right region;
      null = photo saved without one (no diagram, label reads Unspecified). */
  bodyPartKey: BodyPart | null;
  laterality: Laterality | null;
  /** Saved pinpoint X on either diagram; the space says which one it lives on. */
  pin: Pinpoint | null;
  subpart: string | null;
  clinicalNotes: string | null;
  /** Lesion series; photos sharing one are kept contiguous under a heading. */
  lesionGroup: string | null;
}

/** Progress pings from the Rust renderer while it builds the PDF. */
interface ReportProgress {
  /** Photos fully prepared so far. */
  done: number;
  total: number;
  /** "photos" = reading/decrypting, "render" = laying out pages, "handoff" =
      email draft only — the mail client is opening, hide the dialog. */
  stage: 'photos' | 'render' | 'handoff';
}

/** "Left hand" — side prefixed onto the display label for paired regions. */
function siteLabel(photo: Pick<ReportPhoto, 'bodyPart' | 'laterality'>): string {
  return photo.laterality
    ? `${photo.laterality === 'left' ? 'Left' : 'Right'} ${photo.bodyPart}`
    : photo.bodyPart;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function sanitiseFileToken(name: string): string {
  return name.replace(/[/\\?%*:|"<>]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 'yyyy-MM-dd' → local Date, or null. Hand-rolled split on purpose: the
    Date(string) constructor parses calendar dates as UTC midnight, which
    lands on the previous local day for any offset behind UTC. */
function parseLocalDate(value: string | null): Date | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function ReportView() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const patientId = searchParams.get('id') as string;
  // The timeline's filter, carried in the query params by the Report button:
  // the report — preview, Save PDF, email draft and print — covers exactly
  // the photos the grid was showing. Unparseable values fall back to "all".
  const timelineFilter = useMemo<TimelineFilter>(
    () => ({
      series: searchParams.get('series') || null,
      unlinked: searchParams.get('unlinked') === '1',
      bodyPart: BODY_PARTS.find((p) => p === searchParams.get('bodyPart')) ?? null,
      attachments:
        searchParams.get('attachments') === 'with' ||
        searchParams.get('attachments') === 'without'
          ? (searchParams.get('attachments') as 'with' | 'without')
          : 'all',
      date: parseLocalDate(searchParams.get('date')),
    }),
    [searchParams],
  );
  const isFiltered = isFilterActive(timelineFilter);
  // The default email template follows the app theme at compose time
  // (undefined before mount — the compose only opens after that, and the
  // fallback below keeps the light palette). The clinic's branding (logo +
  // name, from Settings) rides into the header the same way.
  const { resolvedTheme: emailTheme } = useTheme();
  const { orgName, logoDataUrl } = useBranding();

  const [patient, setPatient] = useState<Patient | null>(null);
  const [photos, setPhotos] = useState<ReportPhoto[]>([]);
  const [preparedBy, setPreparedBy] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isDrafting, setIsDrafting] = useState(false);
  // Live progress from the Rust renderer; non-null shows the busy dialog.
  const [progress, setProgress] = useState<ReportProgress | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [emailOpen, setEmailOpen] = useState(false);
  // Created on first open from the default template, then kept: a clinician
  // who cancels the compose dialog keeps their edits for the next attempt.
  const [emailDraft, setEmailDraft] = useState<EmailDraft | null>(null);
  // Resolved after mount so the server-prerendered HTML and the first client
  // render agree (no hydration mismatch); the button appears once known.
  const [platform, setPlatform] = useState<'unknown' | 'windows' | 'macos' | 'other'>('unknown');

  useEffect(() => {
    const ua = navigator.userAgent;
    setPlatform(/Windows/.test(ua) ? 'windows' : /Mac/.test(ua) ? 'macos' : 'other');
  }, []);

  useEffect(() => {
    if (!patientId) {
      toast.error('No patient selected');
      router.push('/patients');
      return;
    }

    let cancelled = false;
    async function load() {
      try {
        const p = await patientService.getPatientById(patientId);
        if (!p) {
          toast.error('Patient not found');
          router.push('/patients');
          return;
        }
        const records = await photoService.getPhotosByPatient(patientId, {
          includeDeleted: false,
        });
        const clinician = await accessService
          .getCurrentClinician()
          .then((c) => c.displayName)
          .catch(() => null);
        if (cancelled) return;
        setPreparedBy(clinician ?? p.ownerName ?? 'Clinician');
        if (cancelled) return;

        // Follow the timeline's filter first (a series-only view reports just
        // that series), then cap and order. Previews are downscaled to ~1200px
        // before entering the DOM: 50 full-size base64 strings can push the
        // Windows WebView2 renderer past its memory ceiling (white window /
        // app crash). The PDF paths re-read the originals on disk, so
        // print/email quality is unaffected.
        // ponytail: capped at 50 — even downscaled, a huge timeline keeps
        // growing the page. Upgrade path: paginate the report.
        const filtered = applyTimelineFilter(records, timelineFilter);
        const MAX_REPORT_PHOTOS = 50;
        const recent = [...filtered]
          .sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime())
          .slice(0, MAX_REPORT_PHOTOS)
          .sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
        const ordered = orderReportPhotos(recent);
        const paths = await photoService.getActivePhotoFilePaths(patientId);
        // The preview loop is the long wait (a decrypt invoke + full-size
        // base64 per photo), so the busy dialog starts here — the PDF render
        // later only adds a few seconds on top. `done` counts completed
        // photos; the dialog shows the one being processed (done + 1).
        // Guarded: a stale effect run (filter change, StrictMode remount)
        // must not re-open the dialog after the fresh run cleared it, and a
        // photo-less patient must not flash "0 of 0".
        if (!cancelled && ordered.length > 0) {
          setProgress({ done: 0, total: ordered.length, stage: 'photos' });
        }
        const loaded: ReportPhoto[] = [];
        const bad: string[] = [];
        for (const r of ordered) {
          if (!cancelled) {
            setProgress({ done: loaded.length + bad.length, total: ordered.length, stage: 'photos' });
          }
          const path = paths.get(r.id);
          if (!path) {
            bad.push(r.id);
            continue;
          }
          try {
            const url = await downscaleImageDataUrl(
              await photoService.exportPhotoAsDataUrl(r.id)
            );
            loaded.push({
              id: r.id,
              url,
              path,
              capturedAt: r.capturedAt,
              bodyPart: r.bodyPart ? (BodyPartLabels[r.bodyPart] ?? r.bodyPart) : 'Unspecified',
              bodyPartKey: r.bodyPart,
              laterality: r.laterality,
              pin:
                r.pinX != null && r.pinY != null && r.pinSpace != null
                  ? { x: r.pinX, y: r.pinY, space: r.pinSpace, view: r.pinView ?? 'front' }
                  : null,
              subpart: r.subpart,
              clinicalNotes: r.clinicalNotes,
              lesionGroup: r.lesionGroup,
            });
          } catch {
            bad.push(r.id);
          }
        }
        if (cancelled) return;
        setPatient(p);
        setPhotos(loaded);
        setFailed(bad);
        if (filtered.length > ordered.length) {
          toast.info(
            `Report shows the ${ordered.length} most recent of ${filtered.length} photos.`
          );
        }
      } catch {
        if (!cancelled) toast.error('Failed to load report');
      } finally {
        if (!cancelled) {
          setIsLoading(false);
          setProgress(null);
        }
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [patientId, timelineFilter, router]);

  const consent = useMemo(() => (patient ? consentStatus(patient) : 'none'), [patient]);

  const consentText =
    consent === 'valid'
      ? `${ConsentScopeLabels[patient?.consentScope ?? 'care']}${
          patient?.consentExpiresAt
            ? ` (expires ${format(patient.consentExpiresAt, 'dd/MM/yyyy')})`
            : ''
        }`
      : consent === 'expired'
        ? 'EXPIRED'
        : 'None on record';

  const photoCountLabel = useMemo(() => {
    if (!patient) return '';
    return photos.length === patient.photoCount
      ? `${photos.length} ${photos.length === 1 ? 'photo' : 'photos'}`
      : `${photos.length} of ${patient.photoCount} photos`;
  }, [patient, photos]);

  const timelineLabel = useMemo(() => {
    if (photos.length === 0) return null;
    // Series grouping means the array's ends are not its date extremes (a
    // block starting early can hold the latest capture), so take min/max.
    const times = photos.map((p) => p.capturedAt.getTime());
    const first = new Date(Math.min(...times));
    const last = new Date(Math.max(...times));
    return `${format(first, 'dd/MM/yyyy')} to ${format(last, 'dd/MM/yyyy')}`;
  }, [photos]);

  /** Series name → photo count, for the "n photos" note on series headings. */
  const seriesCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const photo of photos) {
      if (photo.lesionGroup) {
        counts.set(photo.lesionGroup, (counts.get(photo.lesionGroup) ?? 0) + 1);
      }
    }
    return counts;
  }, [photos]);

  /** Progress channel for a report render; "handoff" clears the dialog
   *  because the email handoff blocks the invoke until the mail client is
   *  closed — the dialog must not claim to render then. `alive` filters a
   *  ping that could land after the invoke settled (two overlapping
   *  renders, or an IPC race): without it the non-dismissable dialog would
   *  re-open with nothing left to close it. */
  function makeProgressChannel(alive: { current: boolean }) {
    const channel = new Channel<ReportProgress>();
    channel.onmessage = (p) => {
      if (alive.current) setProgress(p.stage === 'handoff' ? null : p);
    };
    return channel;
  }

  /** The shared report payload for Save PDF and the email draft — same
   *  renderer on the Rust side, so both produce identical PDFs. */
  function buildReportRequest(savePath: string) {
    return {
      savePath,
      patientName: patient!.name,
      dateOfBirth: patient!.dateOfBirth ? formatDateOfBirth(patient!.dateOfBirth) : null,
      treatingClinician: patient!.ownerName ?? null,
      preparedBy,
      preparedAt: format(new Date(), 'dd/MM/yyyy, h:mm a'),
      consentLabel: consentText,
      consentValid: consent === 'valid',
      photoCountLabel,
      timelineLabel,
      photos: photos.map((p) => ({
        path: p.path,
        capturedLabel: format(p.capturedAt, 'dd/MM/yyyy'),
        bodyPart: siteLabel(p),
        bodyPartKey: p.bodyPartKey,
        laterality: p.laterality,
        pinX: p.pin?.x ?? null,
        pinY: p.pin?.y ?? null,
        pinSpace: p.pin?.space ?? null,
        pinView: p.pin?.view ?? null,
        subpart: p.subpart,
        clinicalNotes: p.clinicalNotes,
        seriesLabel: p.lesionGroup,
      })),
    };
  }

  function handlePrint() {
    // WKWebView's window.print() is a silent no-op; go through Tauri's
    // native print dialog instead.
    void auditService.record('photo.export', {
      entityType: 'patient',
      entityId: patientId,
      patientId,
      detail: `case report printed (${photos.length} photos)`,
    });
    invoke('print_report').catch((e: unknown) =>
      toast.error(errorText(e), { duration: 8000 })
    );
  }

  async function handleSavePdf() {
    if (!patient || photos.length === 0 || isGenerating) return;
    const defaultName = `Camog case report - ${sanitiseFileToken(patient.name)} - ${format(new Date(), 'yyyy-MM-dd')}.pdf`;

    const target = await save({
      title: 'Save case report',
      defaultPath: defaultName,
      filters: [{ name: 'PDF document', extensions: ['pdf'] }],
    });
    if (!target) return; // cancelled

    setIsGenerating(true);
    setProgress({ done: 0, total: photos.length, stage: 'photos' });
    const alive = { current: true };
    try {
      const outcome = await invoke<{ pageCount: number }>('generate_case_report', {
        request: buildReportRequest(target),
        onProgress: makeProgressChannel(alive),
      });
      void auditService.record('photo.export', {
        entityType: 'patient',
        entityId: patientId,
        patientId,
        detail: `case report PDF saved (${photos.length} photos, ${outcome.pageCount} pages)`,
      });
      toast.success(`Report saved (${outcome.pageCount} ${outcome.pageCount === 1 ? 'page' : 'pages'})`, {
        description: target,
        action: {
          label: 'Show in Finder',
          onClick: () => {
            void invoke('reveal_saved_report', { path: target }).catch((e: unknown) =>
              toast.error(String(e))
            );
          },
        },
      });
    } catch (error) {
      toast.error(errorText(error), { duration: 8000 });
    } finally {
      alive.current = false;
      setIsGenerating(false);
      setProgress(null);
    }
  }

  /** Opens the compose dialog; the first open builds the default draft. */
  function openEmailCompose() {
    if (!patient || photos.length === 0 || isDrafting) return;
    setEmailDraft(
      (prev) =>
        prev ??
        buildDefaultEmailDraft(
          buildReportRequest(''),
          patient.email ?? '',
          emailTheme === 'dark' ? 'dark' : 'light',
          { orgName, logoDataUrl }
        )
    );
    setEmailOpen(true);
  }

  /**
   * Email draft handoff: the PDF is rendered locally exactly as for
   * Save PDF, then handed to the clinician's own mail client as a draft —
   * MAPISendMail on Windows, an .eml opened in the mail client otherwise
   * (macOS always; Windows too when no MAPI client is registered — press
   * Send or Forward there) — with the message they composed in
   * EmailComposeDialog. Nothing is sent by Camog; the To line only
   * prefills from the edited draft. Audited like print/save.
   */
  async function handleEmailDraft(draft: EmailDraft) {
    if (!patient || photos.length === 0 || isDrafting) return;
    if (platform !== 'windows' && platform !== 'macos') return;

    setIsDrafting(true);
    setProgress({ done: 0, total: photos.length, stage: 'photos' });
    const alive = { current: true };
    try {
      const outcome = await invoke<{ pageCount: number; handoff?: string | null }>(
        'email_case_report',
        {
          request: buildReportRequest(''),
          recipient: draft.recipient.trim() || null,
          custom: { subject: draft.subject, bodyHtml: draft.bodyHtml },
          onProgress: makeProgressChannel(alive),
        }
      );
      setEmailOpen(false);
      // Audited only on a successful handoff, like Save PDF — a failed
      // MAPI/.eml open must not enter the trail as "draft opened".
      if (outcome.handoff === 'saved-only') {
        // No draft opened, but a patient PDF still landed outside the app —
        // audit it like Save PDF so the export trail stays complete.
        void auditService.record('photo.export', {
          entityType: 'patient',
          entityId: patientId,
          patientId,
          detail: `case report PDF saved locally for manual send — no email app linked (${photos.length} photos)`,
        });
      } else {
        void auditService.record('photo.export', {
          entityType: 'patient',
          entityId: patientId,
          patientId,
          detail: `case report email draft opened (${
            outcome.handoff === 'mailto' ? 'compose without auto-attach; PDF saved locally' : 'attached PDF'
          }, ${photos.length} photos)`,
        });
      }
      if (platform === 'macos') {
        toast.success('Draft opened in Mail — press Forward to send it', {
          description: `The PDF is attached (${outcome.pageCount} ${
            outcome.pageCount === 1 ? 'page' : 'pages'
          }).`,
        });
      } else if (outcome.handoff === 'eml') {
        // No MAPI client on this PC: the .eml draft opened in the machine's
        // .eml handler with the HTML body and PDF embedded. Outlook-family
        // clients may open it as an editable draft (Send) or a read view
        // (Forward) — both preserve attachment and formatting.
        toast.success('Draft opened in your email app — press Send or Forward to send it', {
          description: `The PDF is attached (${outcome.pageCount} ${
            outcome.pageCount === 1 ? 'page' : 'pages'
          }).`,
        });
      } else if (outcome.handoff === 'mailto') {
        // No MAPI client on this PC (e.g. new Outlook only): the compose
        // window opened via mailto: but carries no attachment — say so. The
        // file's folder opens on it either way (Downloads, or temp if the
        // copy failed), so the copy stays location-neutral.
        toast.success('Draft opened in your email app — attach the PDF before sending', {
          description: `This PC has no Outlook-MAPI link, so the report (${outcome.pageCount} ${
            outcome.pageCount === 1 ? 'page' : 'pages'
          }) is saved on this computer and its folder is open.`,
        });
      } else if (outcome.handoff === 'saved-only') {
        // Even mailto: has no default app here; the manual flow is complete.
        toast.warning('No email app is set as the default on this PC', {
          duration: 10000,
          description:
            'The report PDF is saved on this computer and the folder is open. Windows Settings → Apps → Default apps can set a Mail app, or attach the PDF from your webmail.',
        });
      } else {
        // MAPI's compose window is modal, so this toast lands after the
        // clinician closes it — confirm the handoff, don't instruct
        // mid-draft.
        toast.success(
          draft.recipient.trim()
            ? 'Draft handed to your email app — recipient prefilled'
            : 'Draft handed to your email app — add the recipient before sending',
          {
            description: `The PDF is attached (${outcome.pageCount} ${
              outcome.pageCount === 1 ? 'page' : 'pages'
            }).`,
          }
        );
      }
    } catch (error) {
      toast.error(errorText(error), {
        duration: 8000,
        description: 'You can still use Save PDF and attach the file yourself.',
      });
    } finally {
      alive.current = false;
      setIsDrafting(false);
      setProgress(null);
    }
  }

  // Busy dialog for every report-preparation wait: the preview loop (the
  // long one — a decrypt invoke + full-size base64 per photo) and the Rust
  // PDF render. Rendered in both the skeleton and the loaded page, since the
  // preview loop runs while the skeleton is up. Non-dismissable (nothing to
  // cancel); mounted after the compose dialog so it stacks on top while an
  // email draft renders, and gone once the mail client takes over (stage
  // "handoff").
  const busyDialog = (
    <Dialog open={progress !== null} onOpenChange={() => { /* busy — not dismissable */ }}>
      <DialogContent showCloseButton={false} className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="size-4" />
            Creating the report
          </DialogTitle>
          <DialogDescription>The PDF is created on this device only.</DialogDescription>
        </DialogHeader>
        {progress?.stage === 'photos' ? (
          <div className="space-y-2">
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Preparing photos {Math.min(progress.done + 1, progress.total)} of{' '}
              {progress.total}…
            </p>
            <div className="h-2 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
              />
            </div>
          </div>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Laying out the pages…
          </p>
        )}
      </DialogContent>
    </Dialog>
  );

  if (isLoading) {
    return (
      <>
        <div className="container mx-auto max-w-4xl px-4 py-8 md:px-6 md:py-10">
          <Skeleton className="h-9 w-56" />
          <Skeleton className="mt-2 h-4 w-80" />
          <Skeleton className="mt-8 h-64 w-full" />
        </div>
        {busyDialog}
      </>
    );
  }

  if (!patient) return null;

  return (
    <>
      <div className="print-page container mx-auto max-w-4xl px-4 py-8 md:px-6 md:py-10">
      <div className="print-hidden mb-6 flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          onClick={() => router.push(`/patients/view?id=${patient.id}`)}
          className="-ml-2"
        >
          <ArrowLeft className="size-4" />
          Back to timeline
        </Button>
        <p className="ml-2 hidden max-w-sm text-xs leading-relaxed text-muted-foreground lg:block">
          The PDF is created on this device only. Send it to your patient from your email or
          messaging app.
        </p>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" onClick={handlePrint} disabled={photos.length === 0}>
            <Printer className="size-4" />
            Print
          </Button>
          {(platform === 'windows' || platform === 'macos') && (
            <Button
              variant="outline"
              onClick={openEmailCompose}
              disabled={photos.length === 0 || isDrafting}
            >
              <Mail className="size-4" />
              Email draft
            </Button>
          )}
          <Button
            onClick={() => void handleSavePdf()}
            disabled={photos.length === 0 || isGenerating}
          >
            {isGenerating ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <FileDown className="size-4" />
            )}
            Save PDF
          </Button>
        </div>
      </div>

      {/* Filtered follow-through: say what the report covers and offer the
          full set back. Chrome only — the print-out stays the document. */}
      {isFiltered && (
        <div className="print-hidden mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border bg-muted/50 px-3 py-2 text-sm">
          <Filter className="size-4 shrink-0 text-muted-foreground" />
          <span>
            Filtered view — showing {photos.length} of {patient.photoCount}{' '}
            {patient.photoCount === 1 ? 'photo' : 'photos'}.
          </span>
          <Button asChild variant="ghost" size="sm" className="h-auto px-2 py-0.5">
            <Link href={`/patients/report?id=${patient.id}`}>Show all</Link>
          </Button>
        </div>
      )}

      {/* Paper preview: the document artifact stays light-themed even in dark
          mode; only the surrounding chrome follows the app theme. */}
      <article className="print-report mx-auto w-full max-w-[820px] rounded-lg border bg-white px-8 py-10 text-zinc-900 shadow-sm md:px-12">
        <header>
          <p className="text-[10px] font-medium uppercase tracking-[0.18em] text-zinc-500">
            Camog · Clinical photo documentation
          </p>
          <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">Patient case report</h1>
            <div className="text-right text-xs leading-relaxed text-zinc-600">
              <p>Prepared by {preparedBy ?? 'Clinician'}</p>
              <p>{format(new Date(), 'dd/MM/yyyy, h:mm a')}</p>
            </div>
          </div>
          <dl className="mt-8 grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-3">
            <div>
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                Patient
              </dt>
              <dd className="mt-1 text-sm font-medium">{patient.name}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                Date of birth
              </dt>
              <dd className="mt-1 text-sm font-medium">
                {patient.dateOfBirth ? formatDateOfBirth(patient.dateOfBirth) : 'Not recorded'}
              </dd>
            </div>
            <div>
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                Photos
              </dt>
              <dd className="mt-1 text-sm font-medium">{photoCountLabel}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                Treating clinician
              </dt>
              <dd className="mt-1 text-sm font-medium">{patient.ownerName ?? 'Not recorded'}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                Photo timeline
              </dt>
              <dd className="mt-1 text-sm font-medium">{timelineLabel ?? '-'}</dd>
            </div>
            <div>
              <dt className="text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                Photo consent
              </dt>
              <dd
                className={`mt-1 text-sm font-medium ${
                  consent === 'valid' ? '' : 'text-red-700'
                }`}
              >
                {consentText}
              </dd>
            </div>
          </dl>
          <div className="mt-8 border-t-2 border-[#007B82]" />
        </header>

        {photos.length === 0 ? (
          <p className="mt-8 text-sm text-zinc-500">No photos on record for this patient.</p>
        ) : (
          <div className="mt-8 space-y-8">
            {photos.map((photo, i) => {
              // Series boundaries get exactly one hairline each: a block opens
              // with a rule above its heading, and an unlabelled photo that
              // follows a block gets its own rule — so a series block always
              // reads as separated from the unlabelled photos around it, and
              // back-to-back series never stack two rules.
              const opensSeries =
                !!photo.lesionGroup && photos[i - 1]?.lesionGroup !== photo.lesionGroup;
              const followsSeries = !photo.lesionGroup && !!photos[i - 1]?.lesionGroup;
              return (
              <div key={photo.id}>
                {/* photo.lesionGroup first: TS narrows it to string for the
                    seriesCounts lookups below (opensSeries implies it). */}
                {photo.lesionGroup && opensSeries && (
                  <div className="print-keep border-t border-zinc-200 pt-4">
                    <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                      Linked series · {seriesCounts.get(photo.lesionGroup)}{' '}
                      {seriesCounts.get(photo.lesionGroup) === 1 ? 'photo' : 'photos'}
                    </p>
                    <p className="mt-1 text-sm font-semibold">{photo.lesionGroup}</p>
                  </div>
                )}
                <figure
                  className={`print-break flex flex-col gap-4 sm:flex-row ${
                    opensSeries ? 'mt-4' : ''
                  } ${followsSeries ? 'border-t border-zinc-200 pt-8' : ''}`}
                >
                <img
                  src={photo.url}
                  alt={`Photo ${i + 1}: ${photo.bodyPart}, taken ${format(photo.capturedAt, 'd MMM yyyy')}`}
                  className="w-full shrink-0 rounded-sm border border-zinc-200 bg-white object-contain sm:w-60"
                />
                <figcaption className="min-w-0 flex-1">
                  <p className="text-sm font-semibold">{format(photo.capturedAt, 'dd/MM/yyyy')}</p>
                  <p className="mt-1 text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                    Photo {i + 1} of {photos.length}
                  </p>
                  <div className="mt-2 flex items-start gap-3">
                    <span
                      className="shrink-0 rounded-sm border border-zinc-200 bg-white p-1"
                      title={`Body map — ${siteLabel(photo)}`}
                      aria-hidden="true"
                    >
                      <BodyMapBadge
                        bodyPart={photo.bodyPartKey}
                        laterality={photo.laterality}
                        pin={photo.pin?.space === 'body' ? photo.pin : null}
                        className="block h-24 w-[60px]"
                      />
                    </span>
                    {photo.bodyPartKey && photo.pin?.space === 'part' && hasPartDetail(photo.bodyPartKey) && (
                      <span
                        className="shrink-0 rounded-sm border border-zinc-200 bg-white p-1"
                        title={`Exact spot — ${bodyPartSurfaceLabel(photo.bodyPartKey, photo.laterality, photo.pin.view)}`}
                        aria-hidden="true"
                      >
                        <svg viewBox="0 0 200 320" className="block h-24 w-[60px]" focusable="false">
                          <PartDetailDiagram
                            part={photo.bodyPartKey}
                            side={photo.laterality}
                            view={photo.pin.view}
                            tone="on-light"
                          />
                          <PinMarker pin={photo.pin} />
                        </svg>
                      </span>
                    )}
                    <p className="text-sm font-medium">
                      {siteLabel(photo)}
                      {photo.subpart ? (
                        <span className="mt-0.5 block text-xs font-normal text-zinc-500">
                          {photo.subpart}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  {photo.clinicalNotes ? (
                    <>
                      <p className="mt-3 text-[10px] font-medium uppercase tracking-[0.12em] text-zinc-500">
                        Notes
                      </p>
                      <p className="mt-1 whitespace-pre-line text-[13px] leading-relaxed text-zinc-700">
                        {photo.clinicalNotes}
                      </p>
                    </>
                  ) : null}
                </figcaption>
              </figure>
              </div>
              );
            })}
          </div>
        )}

        {photos.length > 0 && (
          <footer className="mt-10 border-t border-zinc-200 pt-4">
            <p className="text-xs leading-relaxed text-zinc-500">
              This report was generated locally with Camog on{' '}
              {format(new Date(), 'dd/MM/yyyy, h:mm a')}. All photos and clinical notes remain
              stored on the treating clinician&apos;s device; Camog does not transmit patient
              data.
            </p>
          </footer>
        )}
      </article>

      {failed.length > 0 && (
        <p className="print-hidden mt-4 text-sm text-destructive">
          {failed.length} photo{failed.length === 1 ? '' : 's'} could not be loaded and{' '}
          {failed.length === 1 ? 'was' : 'were'} left out of this report.
        </p>
      )}

      {emailDraft != null && (platform === 'windows' || platform === 'macos') && (
        <EmailComposeDialog
          draft={emailDraft}
          onDraftChange={setEmailDraft}
          open={emailOpen}
          onOpenChange={setEmailOpen}
          onSend={(draft) => void handleEmailDraft(draft)}
          isSending={isDrafting}
          platform={platform}
        />
      )}
      </div>
      {busyDialog}
    </>
  );
}

export default function PatientReportPage() {
  return (
    <Suspense
      fallback={
        <div className="container mx-auto max-w-4xl px-4 py-8 md:px-6 md:py-10">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading report…
          </div>
        </div>
      }
    >
      <ReportView />
    </Suspense>
  );
}
