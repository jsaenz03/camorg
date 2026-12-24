/**
 * Patient Timeline Page
 *
 * Bento timeline of photos for a single patient, plus a back affordance.
 * Photo clicks open an in-place detail dialog (view / edit / delete).
 *
 * Static-export friendly: reads patient id from ?id= query param.
 */

'use client';

import { useSearchParams, useRouter } from 'next/navigation';
import { useState, useCallback, useEffect, useMemo, Suspense } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { format } from 'date-fns';
import { ArrowLeft, AlertCircle, Camera, CalendarCheck, FileText, Globe, Loader2, Lock, Pencil, ShieldCheck, ShieldAlert, Columns2, Trash2 } from 'lucide-react';
import Link from 'next/link';
import type { Patient, ConsentScope } from '@/types/patient';
import { ConsentScopeLabels, consentStatus, reviewStatus } from '@/types/patient';
import type { PhotoRecord } from '@/types/photo';
import { PhotoTimeline } from '@/components/photo/photo-timeline';
import {
  ALL_TIMELINE_FILTER,
  applyTimelineFilter,
  isFilterActive,
  type TimelineFilter,
} from '@/lib/utils/timeline-filter';
import { PhotoDetailDialog } from '@/components/photo/photo-detail-dialog';
import { PhotoCompareDialog } from '@/components/photo/photo-compare-dialog';
import { PhotoChronologyStrip } from '@/components/photo/photo-chronology-strip';
import { comparePredecessor } from '@/lib/photo-compare';
import { DEFAULT_PHOTO_SORT, type PhotoSort } from '@/lib/photo/photo-sort';
import { PhotoUpload } from '@/components/photo/photo-upload';
import { useCapture, reviewFollowUpCapture } from '@/components/capture/capture-provider';
import { ReviewBadge } from '@/components/patient/review-badge';
import { RecordConsentDialog } from '@/components/patient/record-consent-dialog';
import { EmptyState } from '@/components/empty-state';
import { PageHeader } from '@/components/page-header';
import { usePhotos } from '@/lib/hooks/use-photos';
import { useAuth } from '@/lib/auth/auth-context';
import { useBranding } from '@/components/branding-boot';
import { patientService } from '@/lib/services/patient-service';
import { authService } from '@/lib/services/auth-service';
import { confirmDialog } from '@/lib/utils/confirm';
import { notifyAttentionChanged } from '@/lib/services/notification-service';
import { formatDateOfBirth, parseDobInput } from '@/lib/utils/date-formatting';
import { DobInput } from '@/components/patient/dob-input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from 'sonner';

function PatientTimelineView() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const patientId = searchParams.get('id') as string;
  const { clinician, refresh: refreshClinician } = useAuth();
  const { reviewWarningDays, reviewStaleDays } = useBranding();
  const { openCapture, setAmbientPatient } = useCapture();
  const [isMarkingReviewed, setIsMarkingReviewed] = useState(false);

  const [patient, setPatient] = useState<Patient | null>(null);
  // The timeline's active filter, reported up by PhotoTimeline; the Report
  // link turns it into query params so the case report (and its print) covers
  // exactly the photos the grid is showing. Default = no filter → full report.
  const [timelineFilter, setTimelineFilter] = useState<TimelineFilter>(ALL_TIMELINE_FILTER);

  /** Case-report link carrying the timeline's active filter; only the filters
      that are actually set become params, so an unfiltered grid → plain link
      → the full report. */
  const reportHref = useMemo(() => {
    const params = new URLSearchParams({ id: patientId });
    if (timelineFilter.series) params.set('series', timelineFilter.series);
    if (timelineFilter.bodyPart) params.set('bodyPart', timelineFilter.bodyPart);
    if (timelineFilter.attachments !== 'all') {
      params.set('attachments', timelineFilter.attachments);
    }
    if (timelineFilter.date) params.set('date', format(timelineFilter.date, 'yyyy-MM-dd'));
    return `/patients/report?${params.toString()}`;
  }, [patientId, timelineFilter]);
  const [isLoadingPatient, setIsLoadingPatient] = useState(true);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isConsentOpen, setIsConsentOpen] = useState(false);
  const [activePhoto, setActivePhoto] = useState<PhotoRecord | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  // A photo whose Compare action opened the dialog (chronology strip
  // thumbnail, bento tile or carousel thumb): the dialog seeds on it and its
  // predecessor. Null = the header Compare button, which opens on the
  // newest-two default.
  const [compareFocusId, setCompareFocusId] = useState<string | null>(null);

  const { photos, isLoading: isLoadingPhotos, error, refresh } = usePhotos({
    patientId,
    // The "Show deleted photos" preference reveals soft-deleted captures in
    // the timeline (badged, restorable from the detail dialog).
    includeDeleted: clinician?.preferences.showDeletedPhotos ?? false,
  });

  // Memoised so the compare dialog's pick-seeding effect doesn't refire on
  // every parent render. (Photos due for review are flagged per tile in the
  // timeline below — alarm-clock cue on each photo card.)
  const activePhotos = useMemo(
    () => photos.filter((p) => !p.isDeleted),
    [photos],
  );

  // The chronology strip follows the timeline's filter controls exactly like
  // the bento below it — the same shared reducer over the active photos,
  // seeded by the filter PhotoTimeline reports upward.
  const stripPhotos = useMemo(
    () => applyTimelineFilter(activePhotos, timelineFilter),
    [activePhotos, timelineFilter],
  );

  // Photos layout (like patientsView): a per-clinician preference that
  // survives navigation and restarts. The toolbar controls read the
  // persisted value, so a failed save simply leaves the toggle where it was.
  const photosView = clinician?.preferences.photosView ?? 'bento';
  const photosGroupByMonth = clinician?.preferences.photosGroupByMonth ?? false;
  const photosSort = clinician?.preferences.photosSort ?? DEFAULT_PHOTO_SORT;

  function savePhotosView(patch: {
    photosView?: 'bento' | 'carousel';
    photosGroupByMonth?: boolean;
    photosSort?: PhotoSort;
  }) {
    authService
      .updatePreferences(patch)
      .then(() => refreshClinician())
      .catch((err) =>
        toast.error(err instanceof Error ? err.message : 'Could not save the photos view'),
      );
  }

  useEffect(() => {
    if (!patientId) {
      toast.error('No patient selected');
      router.push('/patients');
      return;
    }

    async function loadPatient() {
      try {
        const data = await patientService.getPatientById(patientId);
        if (!data) {
          toast.error('Patient not found');
          router.push('/patients');
          return;
        }
        setPatient(data);
      } catch {
        toast.error('Failed to load patient');
        router.push('/patients');
      } finally {
        setIsLoadingPatient(false);
      }
    }

    loadPatient();
  }, [patientId, router]);

  const handlePhotoClick = useCallback((photo: PhotoRecord) => {
    setActivePhoto(photo);
    setDialogOpen(true);
  }, []);

  /** Compare entry from a photo (chronology strip thumbnail, bento tile's
      pill or carousel thumb): the clicked photo vs its predecessor — the
      previous capture in its lesion series when linked, otherwise the
      capture taken immediately before it — always resolved within the same
      filtered set the strip and galleries show (the galleries may DISPLAY a
      different order via the Sort control; the compare pair is still
      capture-adjacent). The earliest capture in that view has nothing to
      stand beside it yet. */
  const handleComparePhoto = useCallback(
    (photo: PhotoRecord) => {
      if (!comparePredecessor(photo, stripPhotos)) {
        toast.info(
          isFilterActive(timelineFilter)
            ? 'This is the earliest photo in the filtered view — nothing to compare it against yet.'
            : 'This is the earliest photo for this patient — nothing to compare it against yet.',
        );
        return;
      }
      setCompareFocusId(photo.id);
      setCompareOpen(true);
    },
    [stripPhotos, timelineFilter],
  );

  const handleBackClick = useCallback(() => {
    router.push('/patients');
  }, [router]);

  const handleDialogChanged = useCallback(() => {
    refresh();
    // Keep the patient card stats in sync (photo count, last photo time).
    if (patientId) {
      patientService
        .getPatientById(patientId)
        .then(setPatient)
        .catch(() => {});
    }
  }, [refresh, patientId]);

  const handleDialogDeleted = useCallback(() => {
    refresh();
    if (patientId) {
      patientService
        .getPatientById(patientId)
        .then(setPatient)
        .catch(() => {});
    }
  }, [refresh, patientId]);

  /** Uploaded photos go through the same save path as captured ones. */
  const handleUploadSaved = useCallback(() => {
    refresh();
    if (patientId) {
      patientService
        .getPatientById(patientId)
        .then(setPatient)
        .catch(() => {});
    }
  }, [refresh, patientId]);

  // While this patient's file is the page beneath, ANY capture opened over
  // it — the phone-photo toast's Review action included — is addressed to
  // this patient and refreshes the timeline on save, exactly like the
  // Capture button above.
  useEffect(() => {
    if (!patient) return;
    setAmbientPatient({
      patientId: patient.id,
      patientName: patient.name,
      patientDob: patient.dateOfBirth ? format(patient.dateOfBirth, 'd/M/yyyy') : undefined,
      onSaved: handleUploadSaved,
    });
    return () => setAmbientPatient(null);
  }, [patient, handleUploadSaved, setAmbientPatient]);

  /** Opens capture for a review follow-up — prefilled with the original's
      location and linked to it via a shared lesion series on save. */
  const handleSnapReviewPhoto = useCallback(() => {
    if (!patient || !activePhoto) return;
    openCapture(
      reviewFollowUpCapture(activePhoto, {
        patientId: patient.id,
        patientName: patient.name,
        patientDob: patient.dateOfBirth
          ? format(patient.dateOfBirth, 'd/M/yyyy')
          : undefined,
        onSaved: handleUploadSaved,
      }),
    );
  }, [patient, activePhoto, openCapture, handleUploadSaved]);

  if (isLoadingPatient || isLoadingPhotos) {
    return (
      <div className="container mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-10">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="mt-2 h-4 w-64" />
        <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="aspect-square w-full rounded-xl" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="container mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-10">
        <EmptyState
          icon={AlertCircle}
          tone="destructive"
          title="Error loading timeline"
          description={error.message}
          action={<Button onClick={handleBackClick}>Back to patients</Button>}
        />
      </div>
    );
  }

  if (!patient) return null;

  const consent = consentStatus(patient);
  const review = reviewStatus(patient, {
    warningDays: reviewWarningDays,
    staleDays: reviewStaleDays,
  });

  /** One-click "review done": stamps the review, clears the due date. */
  const handleMarkReviewed = async () => {
    setIsMarkingReviewed(true);
    try {
      const updated = await patientService.markReviewed(patient.id);
      setPatient(updated);
      notifyAttentionChanged();
      toast.success(`${patient.name} marked as reviewed`);
    } catch {
      toast.error('Failed to record the review. Please try again.');
    } finally {
      setIsMarkingReviewed(false);
    }
  };

  return (
    <div className="container mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-10">
      <Button variant="ghost" onClick={handleBackClick} className="mb-4 -ml-2">
        <ArrowLeft className="size-4" />
        Back to patients
      </Button>

      <PageHeader
        title={patient.name}
        description={
          <>
            {patient.photoCount} {patient.photoCount === 1 ? 'photo' : 'photos'}
            {patient.dateOfBirth && <> · DOB {formatDateOfBirth(patient.dateOfBirth)}</>}
            {patient.ownerName && <> · Owner: {patient.ownerName}</>}
          </>
        }
        status={
          <>
            {consent === 'valid' ? (
              <Badge variant="outline" className="gap-1 border-primary/40 text-primary" title={patient.consentExpiresAt ? `Expires ${format(patient.consentExpiresAt, 'dd/MM/yyyy')}` : 'No expiry set'}>
                <ShieldCheck className="size-3" />
                {ConsentScopeLabels[patient.consentScope ?? 'care']}
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="gap-1 border-destructive/40 text-destructive"
                title={consent === 'expired' ? 'Photo consent has expired — record new consent below' : 'No photo consent on record — record it below'}
              >
                <ShieldAlert className="size-3" />
                {consent === 'expired' ? 'Consent expired' : 'No consent'}
              </Badge>
            )}
            <ReviewBadge patient={patient} />
            <Badge variant="outline" className="gap-1">
              {patient.isOrgShared ? (
                <>
                  <Globe className="size-3" /> Org-wide
                </>
              ) : (
                <>
                  <Lock className="size-3" /> Private
                </>
              )}
            </Badge>
          </>
        }
        actions={
          <>
            {review === 'overdue' && (
              <Button variant="outline" onClick={handleMarkReviewed} disabled={isMarkingReviewed}>
                {isMarkingReviewed ? <Loader2 className="size-4 animate-spin" /> : <CalendarCheck className="size-4" />}
                Mark reviewed
              </Button>
            )}
            <Button variant="outline" onClick={() => setIsEditOpen(true)}>
              <Pencil className="size-4" />
              Edit details
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setCompareFocusId(null);
                setCompareOpen(true);
              }}
              disabled={patient.photoCount < 2}
              title={patient.photoCount < 2 ? 'Needs at least two photos' : 'Compare two photos side by side'}
            >
              <Columns2 className="size-4" />
              Compare
            </Button>
            <Button variant="outline" asChild>
              <Link href={reportHref}>
                <FileText className="size-4" />
                Report
              </Link>
            </Button>
            <PhotoUpload patient={patient} onSaved={handleUploadSaved} />
            <Button
              onClick={() =>
                openCapture({
                  patientId: patient.id,
                  patientName: patient.name,
                  patientDob: patient.dateOfBirth
                    ? format(patient.dateOfBirth, 'd/M/yyyy')
                    : undefined,
                  onSaved: handleUploadSaved,
                })
              }
            >
              <Camera className="size-4" />
              Capture
            </Button>
          </>
        }
      />

      {consent !== 'valid' && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
          <span>
            {consent === 'expired'
              ? 'This patient’s photo consent has expired. Record new consent before capturing further photos.'
              : 'No photo consent on record for this patient. Record it once they agree to clinical photography.'}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="border-destructive/40 text-destructive hover:bg-destructive/10"
            onClick={() => setIsConsentOpen(true)}
          >
            <ShieldCheck className="size-4" />
            {consent === 'expired' ? 'Record new consent' : 'Record consent'}
          </Button>
        </div>
      )}

      {review === 'overdue' && patient.reviewDueAt && (
        <div className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
          This patient’s review was due {format(patient.reviewDueAt, 'd MMM yyyy')} — use
          “Mark reviewed” once done, or reschedule via Edit details.
        </div>
      )}
      {review === 'stale' && (
        <div className="mb-4 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-700 dark:text-amber-400">
          No review scheduled for this patient and the last activity was a while ago —
          consider setting a review date via Edit details.
        </div>
      )}

      {/* Chronology strip: capture order left → right on a timeline line;
          a thumbnail click compares that photo with its predecessor. Shows
          the filtered set, so it hides when the filters narrow below two.
          Bento-only — the carousel view's big thumbnails carry the same
          compare click themselves. */}
      {photosView === 'bento' && stripPhotos.length >= 2 && (
        <PhotoChronologyStrip
          photos={stripPhotos}
          onCompare={handleComparePhoto}
          className="mb-4"
        />
      )}

      <PhotoTimeline
        photos={photos}
        onPhotoClick={handlePhotoClick}
        onCompare={handleComparePhoto}
        showFilter
        onFilterChange={setTimelineFilter}
        view={photosView}
        groupByMonth={photosGroupByMonth}
        sort={photosSort}
        onViewChange={(v) => void savePhotosView({ photosView: v })}
        onGroupByMonthChange={(g) => void savePhotosView({ photosGroupByMonth: g })}
        onSortChange={(sort) => void savePhotosView({ photosSort: sort })}
        onPhotosChanged={handleDialogChanged}
      />

      <RecordConsentDialog
        patient={patient}
        open={isConsentOpen}
        onOpenChange={setIsConsentOpen}
        onSaved={setPatient}
      />

      <EditPatientDialog
        key={`${patient.id}:${patient.updatedAt.getTime()}`}
        patient={patient}
        open={isEditOpen}
        onOpenChange={setIsEditOpen}
        onSaved={setPatient}
        onDeleted={() => router.push('/patients')}
      />

      <PhotoDetailDialog
        photo={activePhoto}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onChanged={handleDialogChanged}
        onDeleted={handleDialogDeleted}
        onOpenPhoto={handlePhotoClick}
        onSnapReviewPhoto={handleSnapReviewPhoto}
      />

      <PhotoCompareDialog
        photos={stripPhotos}
        open={compareOpen}
        onOpenChange={setCompareOpen}
        focusPhotoId={compareFocusId}
      />
    </div>
  );
}

export default function PatientTimelinePage() {
  return (
    <Suspense
      fallback={
        <div className="container mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-10">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="mt-2 h-4 w-72" />
          <div className="mt-8 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="aspect-square w-full rounded-xl" />
            ))}
          </div>
        </div>
      }
    >
      <PatientTimelineView />
    </Suspense>
  );
}

const editPatientSchema = z.object({
  name: z
    .string()
    .min(1, 'Patient name is required')
    .max(100, 'Patient name must be 100 characters or less')
    .trim(),
  dateOfBirth: z
    .string()
    .refine(
      (v) => !v.trim() || parseDobInput(v) !== null,
      'Enter a valid date, e.g. 4/2/85 or 04/02/1985',
    ),
  /** '' = no consent; otherwise a ConsentScope. */
  consentScope: z.enum(['', 'care', 'education', 'research']),
  /** Optional ISO date (yyyy-mm-dd); '' = no expiry. */
  consentExpiresAt: z
    .string()
    .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Enter a valid date')
    .refine((v) => !v || new Date(v).getTime() > Date.now(), 'Expiry must be in the future'),
  /** Optional ISO date (yyyy-mm-dd); '' = no review scheduled. Past dates
   *  are allowed — that's exactly how a review becomes overdue. */
  reviewDueAt: z
    .string()
    .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Enter a valid date'),
  /** Optional email; only prefills the recipient on report email drafts.
   *  '' = none recorded. */
  email: z
    .string()
    .trim()
    .max(254, 'Email must be 254 characters or less')
    .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid email address'),
});

type EditPatientValues = z.infer<typeof editPatientSchema>;

/**
 * Small dialog to edit a patient's name, optional date of birth, and photo
 * consent. Emptying the date of birth field saves null (date not recorded).
 * Selecting a scope records consent as of now (or keeps the original date if
 * the scope is unchanged); clearing the scope removes consent.
 * Footer also carries the destructive path: Delete patient, behind a
 * type-the-name confirmation.
 */
function EditPatientDialog({
  patient,
  open,
  onOpenChange,
  onSaved,
  onDeleted,
}: {
  patient: Patient;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (patient: Patient) => void;
  onDeleted: () => void;
}) {
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const form = useForm<EditPatientValues>({
    resolver: zodResolver(editPatientSchema),
    defaultValues: {
      name: patient.name,
      dateOfBirth: patient.dateOfBirth ? format(patient.dateOfBirth, 'dd/MM/yyyy') : '',
      consentScope: patient.consentScope ?? '',
      consentExpiresAt: patient.consentExpiresAt ? format(patient.consentExpiresAt, 'yyyy-MM-dd') : '',
      reviewDueAt: patient.reviewDueAt ? format(patient.reviewDueAt, 'yyyy-MM-dd') : '',
      email: patient.email ?? '',
    },
  });

  const handleSubmit = async (values: EditPatientValues) => {
    setIsSaving(true);
    try {
      // Renaming onto another patient's exact name fragments records — the
      // service only warns, so confirm here where the user can still stop.
      if (
        values.name.trim().toLowerCase() !== patient.normalizedName &&
        (await patientService.isDuplicateName(values.name, patient.id)) &&
        !(await confirmDialog(
          `Another patient is already named “${values.name.trim()}”.\n\nSave this patient with the same name anyway?`,
        ))
      ) {
        return;
      }
      const scope = (values.consentScope || null) as ConsentScope | null;
      const expiresAt = values.consentExpiresAt
        ? new Date(`${values.consentExpiresAt}T00:00:00`)
        : null;
      // Keep the original consent date when the scope is untouched; a new
      // scope (or re-selecting after expiry) counts as freshly given.
      const keepDate = scope !== null && scope === patient.consentScope && consentStatus(patient) === 'valid';
      const updated = await patientService.updatePatient(patient.id, {
        name: values.name,
        dateOfBirth: parseDobInput(values.dateOfBirth),
        consent: {
          givenAt: scope ? (keepDate ? patient.consentGivenAt : new Date()) : null,
          scope,
          expiresAt: scope ? expiresAt : null,
        },
        review: {
          dueAt: values.reviewDueAt ? new Date(`${values.reviewDueAt}T00:00:00`) : null,
        },
        email: values.email,
      });
      notifyAttentionChanged();
      toast.success('Patient details updated');
      onSaved(updated);
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? `Failed to update patient: ${error.message}`
          : 'Failed to update patient. Please try again.',
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Bounded dialog: the header and action bar stay put while the form
          scrolls between them — Save never leaves the window on short
          screens. (Same mechanism as the capture/import dialogs.) */}
      <DialogContent className="flex max-h-[95dvh] flex-col overflow-hidden sm:max-w-md">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle>Edit patient details</DialogTitle>
          <DialogDescription>
            Update the patient name, date of birth, email, consent, or review
            schedule.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="flex min-h-0 flex-1 flex-col">
            {/* Full-bleed scroll region (px-6 restores the dialog's inset and
                keeps focused inputs' rings clear of the clip edge). */}
            <div className="-mx-6 min-h-0 flex-1 overflow-y-auto px-6">
            <div className="space-y-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    Patient name <span className="text-destructive">*</span>
                  </FormLabel>
                  <FormControl>
                    <Input {...field} disabled={isSaving} autoFocus />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="dateOfBirth"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Date of birth</FormLabel>
                  <FormControl>
                    <DobInput
                      value={field.value}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      disabled={isSaving}
                    />
                  </FormControl>
                  <FormDescription>
                    Optional — type it (e.g. 4/2/85) or use the calendar. Leave blank for none.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Email (optional)</FormLabel>
                  <FormControl>
                    <Input type="email" {...field} value={field.value ?? ''} disabled={isSaving} />
                  </FormControl>
                  <FormDescription>
                    Used only to prefill the recipient when you email a report
                    draft from this patient&apos;s timeline. Leave blank for none.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="consentScope"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Photo consent</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value} disabled={isSaving}>
                    <FormControl>
                      {/* w-full like the sibling inputs: the scope label's
                          length must not resize the field on selection. */}
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Choose a consent scope" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="">No consent on record</SelectItem>
                      <SelectItem value="care">{ConsentScopeLabels.care}</SelectItem>
                      <SelectItem value="education">{ConsentScopeLabels.education}</SelectItem>
                      <SelectItem value="research">{ConsentScopeLabels.research}</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormDescription>
                    Saving a scope records consent as of today. Changing or clearing it is
                    written to the audit log.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="consentExpiresAt"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Consent expiry (optional)</FormLabel>
                  <FormControl>
                    <Input type="date" {...field} value={field.value ?? ''} disabled={isSaving || !form.watch('consentScope')} />
                  </FormControl>
                  <FormDescription>
                    After this date the patient shows as consent-expired. Leave blank for no expiry.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="reviewDueAt"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Next review date (optional)</FormLabel>
                  <FormControl>
                    <Input type="date" {...field} value={field.value ?? ''} disabled={isSaving} />
                  </FormControl>
                  <FormDescription>
                    The dashboard flags upcoming reviews ahead of time and overdue ones after.
                    Leave blank for none.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            </div>
            </div>

            <DialogFooter className="shrink-0 border-t pt-4 sm:justify-between">
              <Button
                type="button"
                variant="ghost"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setIsDeleteOpen(true)}
                disabled={isSaving}
              >
                <Trash2 className="size-4" />
                Delete patient
              </Button>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={isSaving}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={isSaving}>
                  {isSaving ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      Saving…
                    </>
                  ) : (
                    'Save changes'
                  )}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>

      <DeletePatientDialog
        patient={patient}
        open={isDeleteOpen}
        onOpenChange={setIsDeleteOpen}
        onDeleted={onDeleted}
      />
    </Dialog>
  );
}

/**
 * Hard confirmation for permanently deleting a patient: the Delete button
 * stays disabled until the patient's exact name is typed. Lists everything
 * the delete removes — photos (including deleted ones), attached result
 * files, and sharing grants — and notes the deletion itself is audited.
 */
function DeletePatientDialog({
  patient,
  open,
  onOpenChange,
  onDeleted,
}: {
  patient: Patient;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const [confirmName, setConfirmName] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);

  // Fresh input each time the dialog opens — a previous attempt's typing
  // must never carry over into a later visit.
  useEffect(() => {
    if (open) setConfirmName('');
  }, [open]);

  const canDelete = confirmName.trim() === patient.name;

  const handleDelete = async () => {
    if (!canDelete || isDeleting) return;
    setIsDeleting(true);
    try {
      await patientService.deletePatient(patient.id);
      toast.success(`${patient.name} permanently deleted`);
      onOpenChange(false);
      onDeleted();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? `Failed to delete patient: ${error.message}`
          : 'Failed to delete patient. Please try again.',
      );
    } finally {
      setIsDeleting(false);
    }
  };

  const totalPhotos = patient.photoCount + patient.deletedPhotoCount;

  return (
    <Dialog open={open} onOpenChange={(next) => !isDeleting && onOpenChange(next)}>
      <DialogContent className="flex max-h-[95dvh] flex-col overflow-hidden sm:max-w-md">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle>Delete “{patient.name}”?</DialogTitle>
          <DialogDescription>
            This permanently removes the patient and cannot be undone:
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-6 min-h-0 flex-1 overflow-y-auto px-6">
          <div className="space-y-4">
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li>
                {totalPhotos === 1 ? '1 photo' : `${totalPhotos} photos`} — including any
                soft-deleted ones — and their files on disk
              </li>
              <li>Attached result files and sharing grants</li>
            </ul>
            <p className="text-sm text-muted-foreground">
              The audit log keeps a record of the deletion and of this patient&apos;s history under
              their name at the time.
            </p>

            <div className="space-y-2">
              <Label htmlFor="delete-confirm-name">
                Type <span className="font-semibold">{patient.name}</span> to confirm
              </Label>
              <Input
                id="delete-confirm-name"
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                disabled={isDeleting}
                autoComplete="off"
                autoFocus
              />
            </div>
          </div>
        </div>

        <DialogFooter className="shrink-0 border-t pt-4">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isDeleting}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={handleDelete} disabled={!canDelete || isDeleting} data-confirm-shortcut>
            {isDeleting ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Deleting…
              </>
            ) : (
              <>
                <Trash2 className="size-4" />
                Delete permanently
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
