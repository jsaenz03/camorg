/**
 * PhotoDetailDialog
 *
 * Radix Dialog overlay for a single photo. Shows a zoomable image viewer,
 * metadata, inline edit of diagnosis + clinical notes + lesion series, a body
 * map showing where on the patient the photo was taken, a one-click "mark
 * reviewed" (counts for the photo AND the patient), and soft-delete with a
 * confirmation step. Soft-deleted photos offer Restore instead. The header
 * names the patient — the eye toggle redacts it to initials + age for the
 * consult case — and Compare opens the two-pane viewer on this photo vs its
 * predecessor. "Annotate"
 * replaces the dialog with a fullscreen filerobot editor (text/arrows/shapes)
 * — dynamically imported, and deliberately NOT nested in the Radix dialog:
 * the editor portals its save-modal/popovers/text-input to document.body,
 * where a Radix focus trap and pointer-events lockdown would disable them.
 *
 * Read + edit + delete all flow through photoService — no new routes.
 */

'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import {
  ArchiveRestore,
  CalendarCheck,
  Camera,
  Columns2,
  FolderInput,
  Link2,
  Loader2,
  PenLine,
  Save,
  Trash2,
  Eye,
  EyeOff,
} from 'lucide-react';
import type { PhotoRecord } from '@/types/photo';
import { normalizeLesionGroup } from '@/lib/utils/lesion-group';
import {
  BILATERAL_BODY_PARTS,
  BodyPartLabels,
  bodyPartDisplayLabel,
  bodyPartSurfaceLabel,
  type BodyPart,
  type Laterality,
  type Pinpoint,
} from '@/types/body-part';
import { photoService } from '@/lib/services/photo-service';
import { patientService } from '@/lib/services/patient-service';
import {
  formatCaptureDate,
  formatDateOfBirth,
  shiftCaptureDate,
} from '@/lib/utils/date-formatting';
import { patientAgeYears, patientInitials } from '@/lib/utils/patient-initials';
import { comparePredecessor } from '@/lib/photo-compare';
import { notifyAttentionChanged } from '@/lib/services/notification-service';
import { photoReviewStatus } from '@/lib/utils/photo-review';
import { useBranding } from '@/components/branding-boot';
import { NotFoundError } from '@/lib/validators/errors';
import { PhotoViewer } from './photo-viewer';
import { PhotoCompareDialog } from './photo-compare-dialog';
import { ResultFilesSection } from './result-files-section';
import { ClinicalNotesField } from './clinical-notes-field';
import { DiagnosisField } from './diagnosis-field';
import { PhotoMoveDialog } from './photo-move-dialog';
import { HintTooltip } from './hint-tooltip';
import { BodyMapBadge } from '@/components/patient/body-map-badge';
import { BodyMapPicker, PinMarker } from '@/components/patient/body-map-picker';
import { PartDetailDiagram, hasPartDetail } from '@/components/patient/part-detail-diagram';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';

// ~1 MB editor stack (konva, styled-components) — load on demand only.
const PhotoAnnotator = dynamic(() => import('./photo-annotator'), {
  ssr: false,
  loading: () => (
    <div className="flex h-[60vh] items-center justify-center">
      <Loader2 className="size-8 animate-spin text-muted-foreground" />
    </div>
  ),
});

interface PhotoDetailDialogProps {
  photo: PhotoRecord | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after a successful edit or delete so the parent can refresh. */
  onChanged: () => void;
  /** Called when the photo has been deleted (parent usually navigates back or refreshes). */
  onDeleted?: (photoId: string) => void;
  /**
   * Open another photo in this dialog (used by the lesion-series strip to
   * jump between before/after shots without closing).
   */
  onOpenPhoto?: (photo: PhotoRecord) => void;
  /**
   * Offer "snap a review photo" when Mark reviewed is clicked: called after
   * the review is stamped and this dialog closed, so the parent can open the
   * capture flow for the patient (the follow-up photo links to this one).
   * When absent, Mark reviewed stays a one-click action.
   */
  onSnapReviewPhoto?: () => void;
}

export function PhotoDetailDialog({
  photo,
  open,
  onOpenChange,
  onChanged,
  onDeleted,
  onOpenPhoto,
  onSnapReviewPhoto,
}: PhotoDetailDialogProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [isLoadingImage, setIsLoadingImage] = useState(true);
  const [annotate, setAnnotate] = useState(false);
  const [isSavingAnnotation, setIsSavingAnnotation] = useState(false);

  const [laterality, setLaterality] = useState<Laterality | null>(null);
  const [bodyPart, setBodyPart] = useState<BodyPart | null>(null);
  const [pin, setPin] = useState<Pinpoint | null>(null);
  const [clinicalNotes, setClinicalNotes] = useState('');
  const [diagnosis, setDiagnosis] = useState<string | null>(null);
  // Patient's display name, for the {patient} token in note templates and
  // the header identity; the DOB feeds the redacted chip's age.
  const [patientName, setPatientName] = useState<string | null>(null);
  const [patientDob, setPatientDob] = useState<Date | null>(null);
  // Header redaction (the consult case: showing a patient their lesion's
  // look-alikes). Starts redacted — initials + age only — and the eye
  // reveals the full name and DOB when the clinician wants it. Session-local.
  const [redacted, setRedacted] = useState(true);
  // Compare: this photo vs its predecessor in the patient's pool, in the
  // shared two-pane dialog (fetched on first open — the dialog only knows
  // one photo).
  const [compareOpen, setCompareOpen] = useState(false);
  const [comparePhotos, setComparePhotos] = useState<PhotoRecord[] | null>(null);
  const [isLoadingCompare, setIsLoadingCompare] = useState(false);
  const [lesionGroupInput, setLesionGroupInput] = useState('');
  const [reviewDueInput, setReviewDueInput] = useState('');
  // 'yyyy-MM-dd' from the capture-date input; saved only when the day
  // actually changed (see handleSave).
  const [captureDateInput, setCaptureDateInput] = useState('');
  const [lastReviewedAt, setLastReviewedAt] = useState<Date | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isReviewing, setIsReviewing] = useState(false);
  // Mark-reviewed offer: null = one-click button, otherwise which follow-up
  // choice is pending ('snap' opens the capture flow after stamping).
  const [reviewOffer, setReviewOffer] = useState<'snap' | 'plain' | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const { reviewWarningDays } = useBranding();

  // Series picker data: other series names on this patient (chips) and the
  // sibling photos of this photo's saved series (thumbnail strip).
  const [existingGroups, setExistingGroups] = useState<string[]>([]);
  const [siblings, setSiblings] = useState<PhotoRecord[]>([]);

  // Load full-res image and seed form fields whenever the photo changes.
  const photoId = photo?.id;
  useEffect(() => {
    if (!photoId) return;
    let mounted = true;

    setIsLoadingImage(true);
    setImageUrl(null);

    photoService
      .exportPhotoAsDataUrl(photoId, false)
      .then((url) => {
        if (mounted) setImageUrl(url);
      })
      .catch(() => {
        if (mounted) toast.error('Failed to load image');
      })
      .finally(() => {
        if (mounted) setIsLoadingImage(false);
      });

    return () => {
      mounted = false;
    };
  }, [photoId]);

  // Sync form state when the photo changes.
  useEffect(() => {
    if (!photo) return;
    setLaterality(photo.laterality);
    setBodyPart(photo.bodyPart);
    setPin(
      photo.pinX != null && photo.pinY != null && photo.pinSpace != null
        ? { x: photo.pinX, y: photo.pinY, space: photo.pinSpace, view: photo.pinView ?? 'front' }
        : null,
    );
    setClinicalNotes(photo.clinicalNotes ?? '');
    setDiagnosis(photo.diagnosis ?? null);
    setLesionGroupInput(photo.lesionGroup ?? '');
    setReviewDueInput(photo.reviewDueAt ? format(photo.reviewDueAt, 'yyyy-MM-dd') : '');
    setCaptureDateInput(format(photo.capturedAt, 'yyyy-MM-dd'));
    setLastReviewedAt(photo.lastReviewedAt);
    setConfirmDelete(false);
    setAnnotate(false);
    setReviewOffer(null);
    setRedacted(true);
  }, [photo]);

  // Series-name chips for this patient (the strip below covers siblings).
  const photoPatientId = photo?.patientId;
  useEffect(() => {
    if (!photoPatientId) return;
    let mounted = true;
    photoService
      .getLesionGroups(photoPatientId)
      .then((groups) => {
        if (mounted) setExistingGroups(groups);
      })
      .catch(() => {
        if (mounted) setExistingGroups([]);
      });
    return () => {
      mounted = false;
    };
  }, [photoPatientId]);

  // Patient display name — the {patient} token in note templates and the
  // header identity. Best-effort: a failed lookup just leaves the token
  // literal in the note and the header without a name.
  useEffect(() => {
    if (!photoPatientId) {
      setPatientName(null);
      setPatientDob(null);
      return;
    }
    let mounted = true;
    patientService
      .getPatientById(photoPatientId)
      .then((patient) => {
        if (mounted) {
          setPatientName(patient?.name ?? null);
          setPatientDob(patient?.dateOfBirth ?? null);
        }
      })
      .catch(() => {
        if (mounted) {
          setPatientName(null);
          setPatientDob(null);
        }
      });
    return () => {
      mounted = false;
    };
  }, [photoPatientId]);

  // Siblings of the SAVED series (typing a new name doesn't reshuffle the
  // strip until the change is saved).
  const savedGroup = photo?.lesionGroup;
  useEffect(() => {
    if (!photoPatientId || !savedGroup) {
      setSiblings([]);
      return;
    }
    let mounted = true;
    photoService
      .getPhotosInGroup(photoPatientId, savedGroup)
      .then((list) => {
        if (mounted) setSiblings(list.filter((p) => p.id !== photoId));
      })
      .catch(() => {
        if (mounted) setSiblings([]);
      });
    return () => {
      mounted = false;
    };
  }, [photoPatientId, savedGroup, photoId]);

  if (!photo) return null;

  // Live body part: the picker edits it locally and Save commits it.
  const isBilateral = bodyPart ? BILATERAL_BODY_PARTS.has(bodyPart) : false;

  // Redacted header chip age (null when the DOB is unknown or impossible).
  const patientAge = patientDob ? patientAgeYears(patientDob) : null;

  const photoAlt = `Photo of ${bodyPartDisplayLabel(photo.bodyPart, photo.laterality)}${photo.subpart ? `, ${photo.subpart}` : ''}`;

  // Live review-schedule hint from the date input (it saves with the form,
  // but the hint should reflect what the user is typing right now).
  const parsedReviewDue = reviewDueInput ? new Date(`${reviewDueInput}T00:00:00`) : null;
  const dueStatus = photoReviewStatus(parsedReviewDue, { warningDays: reviewWarningDays });
  const dueHint = (() => {
    if (!parsedReviewDue) {
      return 'Set a date and this photo lands on the dashboard alert list when its review is coming up or overdue.';
    }
    const due = format(parsedReviewDue, 'd MMM yyyy');
    if (dueStatus === 'overdue') return `Overdue — was due ${due}. It’s on the dashboard alert list.`;
    if (dueStatus === 'due-soon') return `Review coming up ${due} — it’s on the dashboard alert list.`;
    return `Scheduled for ${due}.`;
  })();

  // Annotating swaps the Radix dialog for a fullscreen overlay. The editor
  // portals its save-modal, option popovers and text input to document.body —
  // inside a Radix Dialog those are outside the focus trap and the layer's
  // pointer-events lockdown, leaving them unclickable and typing dead.
  if (annotate && imageUrl) {
    return (
      // data-escape-owner: while annotating, Escape belongs to this screen —
      // the dashboard's escape-back must not navigate underneath it.
      <div data-escape-owner="" className="fixed inset-0 z-50 bg-background p-3 md:p-6">
        <div className="h-full w-full overflow-hidden rounded-xl border shadow-lg">
          <PhotoAnnotator
            src={imageUrl}
            alt={photoAlt}
            onSave={handleSaveAnnotation}
            onClose={() => setAnnotate(false)}
          />
        </div>
      </div>
    );
  }

  /** Save the annotated copy as a new photo; the original stays untouched. */
  async function handleSaveAnnotation(blob: Blob) {
    if (!photo) return;
    setIsSavingAnnotation(true);
    try {
      await photoService.saveAnnotatedImageAsNewPhoto(photo.id, blob);
      toast.success('Annotated copy saved as a new photo');
      setAnnotate(false);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save annotation');
    } finally {
      setIsSavingAnnotation(false);
    }
  }

  /** Open the two-pane compare on this photo vs its predecessor (the same
   *  rule as the galleries' Compare pill). The patient's pool is fetched on
   *  first open — the earliest capture has nothing to stand beside it. */
  async function openCompare() {
    if (!photo?.patientId) return;
    setIsLoadingCompare(true);
    try {
      const photos = await photoService.getPhotosByPatient(photo.patientId);
      const sorted = [...photos].sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime());
      if (!comparePredecessor(photo, sorted)) {
        toast.info(
          'This is the earliest photo for this patient — nothing to compare it against yet.',
        );
        return;
      }
      setComparePhotos(sorted);
      setCompareOpen(true);
    } catch {
      toast.error('Failed to load the patient’s photos');
    } finally {
      setIsLoadingCompare(false);
    }
  }

  async function handleRestore() {
    if (!photo) return;
    setIsRestoring(true);
    try {
      await photoService.restorePhoto(photo.id);
      toast.success('Photo restored');
      onChanged();
      onOpenChange(false);
    } catch (err) {
      if (err instanceof NotFoundError) {
        toast.error('Photo no longer exists');
        onOpenChange(false);
      } else {
        toast.error(err instanceof Error ? err.message : 'Failed to restore photo');
      }
    } finally {
      setIsRestoring(false);
    }
  }

  /** One-click review: stamps this photo, clears its scheduled date, and
      counts as the patient's review. With snapPhoto, the review is stamped
      first (identical to the no-photo path), then the dialog closes and the
      parent's capture flow opens — the follow-up photo links to this one. */
  async function handleReview(snapPhoto: boolean) {
    if (!photo) return;
    setIsReviewing(true);
    try {
      const updated = await photoService.reviewPhoto(photo.id);
      setLastReviewedAt(updated.lastReviewedAt);
      setReviewDueInput('');
      setReviewOffer(null);
      notifyAttentionChanged();
      onChanged();
      if (snapPhoto) {
        toast.success('Marked reviewed — snap the follow-up to link it with this photo');
        onOpenChange(false);
        onSnapReviewPhoto?.();
      } else {
        toast.success('Marked reviewed — this also counts as the patient’s review');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to record the review');
    } finally {
      setIsReviewing(false);
    }
  }

  async function handleSave() {
    // bodyPart may be null: the photo was saved without one and the picker
    // was left untouched — that edits fine (it inherits one when linked).
    if (!photo) return;
    // The input is day-precision while the stored capture time carries a
    // clock time: send it only when the day actually changed, so an
    // untouched save can't round-trip (and drift) the stored time.
    const captureDayChanged = captureDateInput !== format(photo.capturedAt, 'yyyy-MM-dd');
    const shiftedCapture = captureDayChanged
      ? shiftCaptureDate(photo.capturedAt, captureDateInput)
      : null;
    setIsSaving(true);
    try {
      await photoService.updatePhoto(photo.id, {
        bodyPart,
        laterality: isBilateral ? laterality : null,
        clinicalNotes: clinicalNotes.trim() || null,
        diagnosis: diagnosis?.trim() || null,
        lesionGroup: normalizeLesionGroup(lesionGroupInput),
        reviewDueAt: parsedReviewDue,
        capturedAt: shiftedCapture ?? undefined,
        pinX: pin?.x ?? null,
        pinY: pin?.y ?? null,
        pinSpace: pin?.space ?? null,
        pinView: pin?.view ?? null,
      });
      toast.success('Photo updated');
      onChanged();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update photo');
    } finally {
      setIsSaving(false);
    }
  }

  async function handleDelete() {
    if (!photo) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setIsDeleting(true);
    try {
      await photoService.deletePhoto(photo.id);
      toast.success('Photo deleted');
      onDeleted?.(photo.id);
      onChanged();
      onOpenChange(false);
    } catch (err) {
      if (err instanceof NotFoundError) {
        toast.error('Photo no longer exists');
        onOpenChange(false);
      } else {
        toast.error(err instanceof Error ? err.message : 'Failed to delete photo');
      }
    } finally {
      setIsDeleting(false);
      setConfirmDelete(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Bounded flex column: the dialog never exceeds the viewport. Below md
          the whole body is one scroll container; from md up the panes get a
          fixed height and scroll individually. */}
      <DialogContent className="flex max-h-[95dvh] w-full flex-col overflow-hidden p-0 sm:max-w-3xl md:max-w-4xl lg:max-w-5xl">
        <DialogHeader className="shrink-0 border-b p-4 sm:p-6">
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-8 text-base">
            {/* Patient identity leads the header; the eye redacts it to
                initials + age for the consult case (showing a patient this
                lesion's look-alikes). */}
            {patientName && (
              <span className="flex min-w-0 items-center gap-1.5 text-sm">
                <span className="truncate font-semibold">{redacted ? patientInitials(patientName) : patientName}</span>
                <span className="shrink-0 font-normal text-muted-foreground">
                  {redacted
                    ? (patientAge !== null ? `· ${patientAge}` : null)
                    : patientDob
                      ? `· DOB ${formatDateOfBirth(patientDob)}`
                      : null}
                </span>
              </span>
            )}
            <Badge variant="secondary">
              {bodyPartDisplayLabel(photo.bodyPart, photo.laterality)}
            </Badge>
            {photo.subpart && <Badge variant="outline">{photo.subpart}</Badge>}
            {photo.isDeleted && <Badge variant="destructive">Deleted</Badge>}
            <span className="text-muted-foreground font-normal">
              {formatCaptureDate(photo.capturedAt)}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="mr-2 size-7 shrink-0"
              aria-label={redacted ? 'Show patient details' : 'Hide patient details'}
              aria-pressed={redacted}
              title={
                redacted
                  ? 'Show name and date of birth'
                  : 'Show only initials and age — hide name and date of birth'
              }
              onClick={() => setRedacted((r) => !r)}
            >
              {redacted ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </Button>
          </DialogTitle>
          <DialogDescription className="sr-only">
            Photo details and metadata
          </DialogDescription>
        </DialogHeader>

        {/* Bounded grid: the image row is capped, the form column scrolls
            internally, and the action bar is pinned outside the scroll
            region at every breakpoint — content never slides under it. */}
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,45vh)_minmax(0,1fr)] gap-0 overflow-hidden md:h-[60vh] md:grid-cols-[1.4fr_1fr] md:grid-rows-1">
          {/* Image viewer: zoom/pan; Annotate opens a fullscreen editor */}
          <div className="relative flex h-[45vh] shrink-0 items-center justify-center bg-black/95 p-2 sm:p-4 md:h-auto">
            {isLoadingImage ? (
              <Loader2 className="size-8 animate-spin text-muted-foreground" />
            ) : imageUrl ? (
              <>
                <PhotoViewer
                  src={imageUrl}
                  alt={photoAlt}
                  className="h-full w-full"
                />
                {!photo.isDeleted && (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="absolute left-3 top-3 gap-1.5"
                      disabled={isSaving || isDeleting || isSavingAnnotation}
                      onClick={() => setAnnotate(true)}
                    >
                      <PenLine className="size-4" />
                      Annotate
                    </Button>
                    {/* Opposite corner: this photo vs its predecessor, in the
                        shared two-pane compare dialog. */}
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="absolute right-3 top-3 gap-1.5"
                      disabled={isSaving || isDeleting || isSavingAnnotation || isLoadingCompare}
                      onClick={() => void openCompare()}
                    >
                      {isLoadingCompare ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Columns2 className="size-4" />
                      )}
                      Compare
                    </Button>
                  </>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Image unavailable</p>
            )}
          </div>

          {/* Metadata form in a wrapper column: an inner scroll region with
              the action bar as a pinned sibling below it. On mobile the image
              row stays visible while the form scrolls under the bar. The
              column is a real form: Enter in the series/review-date fields
              saves (the pinned Save button submits it via form=;
              textareas keep Enter for newlines). Every button inside is
              type="button" — only Save submits. */}
          <form
            id="photo-detail-form"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSave();
            }}
            className="flex min-h-0 min-w-0 flex-col border-t md:border-l md:border-t-0"
          >
            {/* min-w-0 lets long file names truncate instead of inflating this
                grid column's min-content width and squeezing the photo pane. */}
            <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
            {/* Body map: where on the patient this photo was taken. Editable
                in place — the picker updates the body part, side and pinpoint
                locally; Save commits them. The highlight follows the side
                toggle live, and the X renders on whichever diagram it was
                placed on (body map, or the part's zoomed detail view). */}
            <div className="space-y-1.5">
              <Label>Where on the body</Label>
              <div className="flex flex-wrap items-end gap-3">
                <div
                  className="shrink-0 rounded-lg bg-white p-2 shadow-sm ring-1 ring-black/10"
                  title={`${bodyPartDisplayLabel(bodyPart ?? photo.bodyPart, isBilateral ? laterality : null)} — body map`}
                >
                  <BodyMapBadge
                    bodyPart={bodyPart ?? photo.bodyPart}
                    laterality={isBilateral ? laterality : null}
                    pin={pin?.space === 'body' ? pin : null}
                    className="block h-32 w-20"
                  />
                </div>
                {pin?.space === 'part' && bodyPart && hasPartDetail(bodyPart) && (
                  <div
                    className="shrink-0 rounded-lg bg-white p-2 shadow-sm ring-1 ring-black/10"
                    title={`${bodyPartSurfaceLabel(bodyPart, isBilateral ? laterality : null, pin.view)} — exact spot`}
                  >
                    <svg
                      viewBox="0 0 200 320"
                      width={200}
                      height={320}
                      className="block h-32 w-20"
                      aria-hidden="true"
                      focusable="false"
                    >
                      <PartDetailDiagram
                        part={bodyPart}
                        side={isBilateral ? laterality : null}
                        view={pin.view}
                        tone="on-light"
                      />
                      <PinMarker pin={pin} />
                    </svg>
                  </div>
                )}
                <p className="max-w-full min-w-0 pb-1 text-sm text-muted-foreground">
                  {(pin?.space === 'part' && bodyPart
                    ? bodyPartSurfaceLabel(bodyPart, isBilateral ? laterality : null, pin.view)
                    : bodyPartDisplayLabel(bodyPart ?? photo.bodyPart, isBilateral ? laterality : null))}
                  {photo.subpart ? ` — ${photo.subpart}` : ''}
                </p>
              </div>
              <BodyMapPicker
                value={bodyPart ?? undefined}
                laterality={laterality}
                pin={pin}
                onSelect={(part, side) => {
                  setBodyPart(part);
                  setLaterality(side);
                }}
                onPinChange={setPin}
                disabled={isSaving || isDeleting}
              />
            </div>

            <dl className="grid grid-cols-3 gap-y-2 text-sm">
              <dt className="flex items-center gap-1 text-muted-foreground">
                Captured
                <HintTooltip label="capture date">
                  Re-date a photo here — e.g. an import that saved with
                  today&rsquo;s date. The time of day is kept, and the photo
                  moves to match in the timeline, series and reports.
                </HintTooltip>
              </dt>
              <dd className="col-span-2">
                {/* Day-precision edit of the saved capture time: re-date an
                    import here instead of the capture-time-only override at
                    save. Saves with the form (pinned Save button). */}
                <Input
                  type="date"
                  aria-label="Capture date"
                  value={captureDateInput}
                  min="1900-01-01"
                  max={format(new Date(), 'yyyy-MM-dd')}
                  onChange={(e) => setCaptureDateInput(e.target.value)}
                  disabled={isSaving || isDeleting}
                />
              </dd>
              <dt className="text-muted-foreground">Last reviewed</dt>
              <dd className="col-span-2">
                {lastReviewedAt ? formatCaptureDate(lastReviewedAt) : 'Never'}
              </dd>
              <dt className="text-muted-foreground">File size</dt>
              <dd className="col-span-2">{(photo.fileSizeBytes / 1024).toFixed(1)} KB</dd>
            </dl>

            <ResultFilesSection photoId={photo.id} isDeleted={photo.isDeleted} />

            {!photo.isDeleted && (
              <div className="space-y-2 rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-1 text-sm font-medium">
                    Review
                    <HintTooltip label="mark reviewed">
                      Mark reviewed records today for this photo, clears a
                      scheduled date, and counts as the patient&rsquo;s review
                      too.
                    </HintTooltip>
                  </p>
                  {reviewOffer ? (
                    <div className="flex gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void handleReview(true)}
                        disabled={isReviewing || isSaving || isDeleting || isSavingAnnotation}
                      >
                        {reviewOffer === 'snap' && isReviewing ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <Camera className="size-4" />
                        )}
                        Snap photo
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleReview(false)}
                        disabled={isReviewing || isSaving || isDeleting || isSavingAnnotation}
                      >
                        {reviewOffer === 'plain' && isReviewing ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : (
                          <CalendarCheck className="size-4" />
                        )}
                        No photo needed
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        onSnapReviewPhoto ? setReviewOffer('snap') : void handleReview(false)
                      }
                      disabled={isReviewing || isSaving || isDeleting || isSavingAnnotation}
                    >
                      {isReviewing ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <CalendarCheck className="size-4" />
                      )}
                      Mark reviewed
                    </Button>
                  )}
                </div>
                {reviewOffer && (
                  <p className="text-xs text-muted-foreground">
                    Snap a follow-up photo now and it saves into the same series as
                    this one — before/after linked in one strip.
                  </p>
                )}
                <div className="space-y-1.5">
                  <Label htmlFor="photo-review-due">Next review date (optional)</Label>
                  {reviewDueInput ? (
                    <Input
                      id="photo-review-due"
                      type="date"
                      value={reviewDueInput}
                      onChange={(e) => setReviewDueInput(e.target.value)}
                      disabled={isSaving || isDeleting || isReviewing}
                    />
                  ) : (
                    // No date is ever pre-filled: an empty date input can render
                    // with today's date in some webviews, which reads as
                    // scheduled when it isn't — offer an explicit setter instead.
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setReviewDueInput(format(new Date(), 'yyyy-MM-dd'))}
                      disabled={isSaving || isDeleting || isReviewing}
                    >
                      <CalendarCheck className="size-4" />
                      Set a review date
                    </Button>
                  )}
                  <p className="text-xs text-muted-foreground">{dueHint}</p>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center gap-1">
                <Label htmlFor="photo-series">Lesion series</Label>
                <HintTooltip label="lesion series">
                  Name a series to link before/after photos of the same lesion —
                  they badge together in the timeline and can be filtered as
                  one. You can also drag one photo tile onto another in any
                  gallery: drop onto a different series (or an unlinked photo)
                  to link, onto the same series to unlink.
                </HintTooltip>
              </div>
              <Input
                id="photo-series"
                value={lesionGroupInput}
                onChange={(e) => setLesionGroupInput(e.target.value)}
                placeholder="e.g., Left cheek mole — before/after"
                maxLength={100}
                disabled={isSaving || isDeleting}
              />
              {existingGroups.filter((g) => g !== lesionGroupInput.trim()).length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {existingGroups
                    .filter((g) => g !== lesionGroupInput.trim())
                    .map((group) => (
                      <button
                        key={group}
                        type="button"
                        disabled={isSaving || isDeleting}
                        onClick={() => setLesionGroupInput(group)}
                        title={`Use the existing series “${group}”`}
                        className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                      >
                        <Link2 className="size-3" />
                        {group}
                      </button>
                    ))}
                </div>
              )}
              {siblings.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-xs text-muted-foreground">
                    Other {siblings.length === 1 ? 'photo' : 'photos'} in this series
                    (oldest first) — click to open:
                  </p>
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {siblings.map((sibling) => (
                      <SiblingThumb
                        key={sibling.id}
                        photo={sibling}
                        onOpen={() => onOpenPhoto?.(sibling)}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>

            <DiagnosisField
              id="photo-diagnosis"
              value={diagnosis}
              onChange={setDiagnosis}
              disabled={isSaving || isDeleting}
            />

            <ClinicalNotesField
              id="photo-notes"
              value={clinicalNotes}
              onChange={setClinicalNotes}
              disabled={isSaving || isDeleting}
              patientName={patientName}
              bodyPartLabel={bodyPart ? BodyPartLabels[bodyPart] : null}
            />

          </div>

          {/* Pinned action bar: a sibling of the scroll region, so form
              content stops above it instead of peeking underneath. */}
          <div className="shrink-0 border-t bg-background px-4 pb-4 pt-3 sm:px-6 sm:pb-6">
            {confirmDelete && (
              <p className="pb-2 text-xs text-destructive">
                Click again to remove this photo — it can be restored while it
                stays in deleted.
              </p>
            )}
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-between">
              <div className="flex flex-col gap-2 sm:flex-row">
                {photo.isDeleted ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleRestore}
                    disabled={isSaving || isRestoring}
                  >
                    {isRestoring ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <ArchiveRestore className="size-4" />
                    )}
                    Restore photo
                  </Button>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={handleDelete}
                      disabled={isSaving || isDeleting}
                    >
                      {isDeleting ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : (
                        <Trash2 className="size-4" />
                      )}
                      {confirmDelete ? 'Confirm delete' : 'Delete'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setMoveOpen(true)}
                      disabled={isSaving || isDeleting}
                    >
                      <FolderInput className="size-4" />
                      Move
                    </Button>
                  </>
                )}
              </div>
              <Button
                type="submit"
                form="photo-detail-form"
                disabled={isSaving || isDeleting}
              >
                {isSaving ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Save className="size-4" />
                )}
                Save changes
              </Button>
            </div>
          </div>
          </form>
        </div>
        {photo && (
          <PhotoCompareDialog
            photos={comparePhotos ?? []}
            open={compareOpen}
            onOpenChange={setCompareOpen}
            focusPhotoId={photo.id}
          />
        )}
        {photo && (
          <PhotoMoveDialog
            photo={photo}
            open={moveOpen}
            onOpenChange={setMoveOpen}
            onMoved={() => {
              // The photo left this patient's record — close the detail view;
              // galleries refresh on the attention event the service fires.
              setMoveOpen(false);
              onChanged();
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Compact thumbnail for one sibling photo in the lesion series strip.
 * Clicking jumps the dialog to that photo (via onOpenPhoto).
 */
function SiblingThumb({ photo, onOpen }: { photo: PhotoRecord; onOpen: () => void }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    photoService
      .exportPhotoAsDataUrl(photo.id, true)
      .then((u) => {
        if (mounted) setUrl(u);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [photo.id]);

  return (
    <button
      type="button"
      onClick={onOpen}
      title={`Captured ${formatCaptureDate(photo.capturedAt)} — open this photo`}
      aria-label={`Open photo from ${formatCaptureDate(photo.capturedAt)} in the same series`}
      className="relative h-16 w-16 shrink-0 overflow-hidden rounded-md border transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {url ? (
        <img
          src={url}
          alt={`Photo from ${formatCaptureDate(photo.capturedAt)} in the same series`}
          className="h-full w-full object-cover"
          loading="lazy"
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center bg-muted">
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        </span>
      )}
      <span className="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1 text-center text-[9px] leading-3 text-white">
        {format(photo.capturedAt, 'd/M/yy')}
      </span>
    </button>
  );
}
