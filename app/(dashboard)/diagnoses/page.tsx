'use client';

/**
 * Diagnoses page.
 *
 * Cross-patient review of labelled photos: every photo tagged with a
 * diagnosis (photo details → Diagnosis) groups under its label so
 * same-diagnosis lesions can be compared side by side. Patient identity
 * shows as initials until revealed (per-clinician toggle), and the
 * include-picker decides which diagnoses the page shows, so a broad
 * library doesn't flood the screen. The labels are the clinician's own
 * records — nothing here suggests one.
 */

import { useMemo, useState } from 'react';
import { Eye, EyeOff, Images, ListFilter, Tags } from 'lucide-react';
import Link from 'next/link';
import { toast } from 'sonner';

import { useAllPhotos } from '@/lib/hooks/use-all-photos';
import { useAuth } from '@/lib/auth/auth-context';
import { authService } from '@/lib/services/auth-service';
import { groupByDiagnosis, DIAGNOSIS_GROUP_CAP } from '@/lib/utils/diagnosis-groups';
import { patientInitials } from '@/lib/utils/patient-initials';
import type { PhotoRecord } from '@/types/photo';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { PhotoCard } from '@/components/photo/photo-card';
import { PhotoDetailDialog } from '@/components/photo/photo-detail-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Skeleton } from '@/components/ui/skeleton';

/** One checkbox row of the include-picker (label + name + photo count). */
function IncludeRow({
  id,
  label,
  count,
  checked,
  onToggle,
}: {
  id: string;
  label: string;
  count: number;
  checked: boolean;
  onToggle: (checked: boolean) => void;
}) {
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent"
    >
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(v) => onToggle(v === true)}
        className="shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <Badge variant="secondary" className="shrink-0">
        {count}
      </Badge>
    </label>
  );
}

export default function DiagnosesPage() {
  const { clinician, refresh: refreshClinician } = useAuth();
  // Controls read the persisted values, so a failed save leaves the toggle
  // where it was (same rule as the patients grid/table switch).
  const reveal = clinician?.preferences.diagnosesRevealIdentity ?? false;
  const selection = clinician?.preferences.diagnosesTabSelection ?? null;

  // One big page (local SQLite) — grouping needs the whole labelled set,
  // so this pages less aggressively than the photo browser's 200.
  const { photos, total, hasMore, isLoading, error, loadMore, refresh } = useAllPhotos({
    pageSize: 400,
  });

  // "Show all" per group is a session state — the cap re-applies next visit.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [activePhoto, setActivePhoto] = useState<PhotoRecord | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const groups = useMemo(() => groupByDiagnosis(photos), [photos]);
  const selectionSet = useMemo(
    () => (selection === null ? null : new Set(selection)),
    [selection],
  );
  const included = useMemo(
    () =>
      selectionSet === null
        ? groups
        : groups.filter((g) => selectionSet.has(g.diagnosis)),
    [groups, selectionSet],
  );
  const labelledCount = groups.reduce((sum, g) => sum + g.photos.length, 0);

  function savePrefs(patch: {
    diagnosesRevealIdentity?: boolean;
    diagnosesTabSelection?: string[] | null;
  }) {
    authService
      .updatePreferences(patch)
      .then(() => refreshClinician())
      .catch((err) => toast.error(err instanceof Error ? err.message : 'Save failed'));
  }

  /** First narrow from "all" materialises the current group list (minus the
   *  unticked one), so the frozen selection survives future labels appearing. */
  function toggleIncluded(diagnosis: string, checked: boolean) {
    const next = new Set(selectionSet ?? groups.map((g) => g.diagnosis));
    if (checked) next.add(diagnosis);
    else next.delete(diagnosis);
    savePrefs({ diagnosesTabSelection: [...next] });
  }

  function toggleExpanded(diagnosis: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(diagnosis)) next.delete(diagnosis);
      else next.add(diagnosis);
      return next;
    });
  }

  function handlePhotoClick(photo: PhotoRecord) {
    setActivePhoto(photo);
    setDialogOpen(true);
  }

  return (
    <div className="container mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-10">
      <PageHeader
        title="Diagnoses"
        description="Photos you've labelled with the same diagnosis, grouped for side-by-side review across patients. Names show as initials until you reveal them."
        actions={
          <div className="flex gap-2">
            <Popover modal>
              <PopoverTrigger asChild>
                <Button variant="outline">
                  <ListFilter className="size-4" />
                  {selection === null
                    ? 'All diagnoses'
                    : `Included: ${included.length} of ${groups.length}`}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72 p-1">
                {groups.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-muted-foreground">
                    Nothing to pick yet — label a photo first.
                  </p>
                ) : (
                  <div className="max-h-64 overflow-y-auto overscroll-contain">
                    {groups.map((g, i) => (
                      <IncludeRow
                        key={g.diagnosis}
                        id={`diagnosis-include-${i}`}
                        label={g.diagnosis}
                        count={g.photos.length}
                        checked={selectionSet === null ? true : selectionSet.has(g.diagnosis)}
                        onToggle={(checked) => toggleIncluded(g.diagnosis, checked)}
                      />
                    ))}
                  </div>
                )}
                <div className="flex items-center justify-between border-t px-2 py-1.5">
                  <button
                    type="button"
                    className="text-xs text-primary hover:underline"
                    onClick={() => savePrefs({ diagnosesTabSelection: null })}
                  >
                    Include all
                  </button>
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:underline"
                    onClick={() => savePrefs({ diagnosesTabSelection: [] })}
                  >
                    Exclude all
                  </button>
                </div>
              </PopoverContent>
            </Popover>
            <Button variant="outline" onClick={() => savePrefs({ diagnosesRevealIdentity: !reveal })}>
              {reveal ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              {reveal ? 'Hide names' : 'Show names'}
            </Button>
          </div>
        }
      />

      {groups.length > 0 && (
        <p className="mb-3 text-sm text-muted-foreground">
          {labelledCount} labelled {labelledCount === 1 ? 'photo' : 'photos'} ·{' '}
          {groups.length} {groups.length === 1 ? 'diagnosis' : 'diagnoses'}
        </p>
      )}

      {isLoading ? (
        <div className="space-y-6">
          {[0, 1].map((s) => (
            <div key={s} className="space-y-2">
              <Skeleton className="h-5 w-48" />
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="aspect-square rounded-xl" />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <EmptyState
          icon={Images}
          title="Couldn't load photos"
          description={error.message}
          action={
            <Button variant="outline" onClick={() => void refresh()}>
              Try again
            </Button>
          }
        />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={Tags}
          title="No labelled photos yet"
          description="Add a diagnosis to a photo from its details — open a photo in the gallery, then fill in Diagnosis. Photos sharing a label gather here."
          action={
            <Button asChild>
              <Link href="/photos">Open the photo gallery</Link>
            </Button>
          }
        />
      ) : included.length === 0 ? (
        <EmptyState
          icon={ListFilter}
          title="Every diagnosis is excluded"
          description="The include picker decides which groups this page shows — bring them back any time."
          action={
            <Button variant="outline" onClick={() => savePrefs({ diagnosesTabSelection: null })}>
              Include all
            </Button>
          }
        />
      ) : (
        <>
          <div className="space-y-8">
            {included.map((group) => {
              const isOpen = expanded.has(group.diagnosis);
              const shown = isOpen
                ? group.photos
                : group.photos.slice(0, DIAGNOSIS_GROUP_CAP);
              return (
                <section key={group.diagnosis} className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold tracking-tight">{group.diagnosis}</h2>
                    <Badge variant="secondary">{group.photos.length}</Badge>
                    {group.photos.length > DIAGNOSIS_GROUP_CAP && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-xs text-muted-foreground"
                        onClick={() => toggleExpanded(group.diagnosis)}
                      >
                        {isOpen ? 'Show recent only' : `Show all ${group.photos.length}`}
                      </Button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                    {shown.map((photo) => (
                      <PhotoCard
                        key={photo.id}
                        photo={photo}
                        onClick={() => handlePhotoClick(photo)}
                        identityLabel={
                          reveal ? photo.patientName : patientInitials(photo.patientName)
                        }
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
          {hasMore && (
            <div className="mt-6 flex justify-center">
              <Button variant="outline" onClick={loadMore} disabled={isLoading}>
                Load more ({total - photos.length} remaining)
              </Button>
            </div>
          )}
        </>
      )}

      <PhotoDetailDialog
        photo={activePhoto}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onChanged={refresh}
        onOpenPhoto={handlePhotoClick}
      />
    </div>
  );
}
