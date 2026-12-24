'use client';

/**
 * Photos page.
 *
 * Cross-patient photo browser. A left filter rail (shadcn Calendar for a
 * single-day filter, body-part Select, patient Select) narrows an asymmetric
 * bento grid of all photos. Clicking a photo opens the detail dialog.
 */

import { useMemo, useState, useEffect, useRef } from 'react';
import { Images, FilterX, Camera, Upload } from 'lucide-react';
import { useAllPhotos } from '@/lib/hooks/use-all-photos';
import { usePatients } from '@/lib/hooks/use-patients';
import { useAuth } from '@/lib/auth/auth-context';
import { useCapture, reviewFollowUpCapture } from '@/components/capture/capture-provider';
import { BODY_PARTS, BodyPartLabels } from '@/types/body-part';
import type { BodyPart } from '@/types/body-part';
import type { PhotoRecord } from '@/types/photo';
import { startOfDay, endOfDay } from 'date-fns';
import { rangeSelectIds } from '@/lib/utils/box-select';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { PhotoBento } from '@/components/photo/photo-bento';
import { PhotoBulkActions } from '@/components/photo/photo-bulk-actions';
import { PhotoDetailDialog } from '@/components/photo/photo-detail-dialog';
import { ImportPhotosDialog } from '@/components/photo/import-photos-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Calendar } from '@/components/ui/calendar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export default function PhotosPage() {
  const { clinician } = useAuth();
  const { openCapture } = useCapture();
  const [selectedDate, setSelectedDate] = useState<Date | undefined>();
  // The series the grid is filtered to — set by clicking a bento stack.
  const [seriesFocus, setSeriesFocus] = useState<string | null>(null);
  const [bodyPart, setBodyPart] = useState<BodyPart | 'all'>('all');
  const [patientId, setPatientId] = useState<string | 'all'>('all');
  const [attachments, setAttachments] = useState<'any' | 'with' | 'without'>('any');

  const [activePhoto, setActivePhoto] = useState<PhotoRecord | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  // ⌘/Ctrl multi-select feeding drag-the-selection linking (same as the
  // patient timeline). Resolved against the rendered page so photos that
  // scroll out via pagination drop out of the carry.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  // The last-picked tile — Shift-click extends the selection from here.
  const anchorIdRef = useRef<string | null>(null);

  // Filters run server-side (SQL) with the access scope, so the grid shows
  // the true filtered set instead of a client-side subset of the newest 500.
  const dayFilter = useMemo(() => {
    if (!selectedDate) return {};
    const from = startOfDay(selectedDate);
    const to = endOfDay(selectedDate);
    return { from, to };
  }, [selectedDate]);

  const {
    photos,
    total,
    hasMore,
    isLoading,
    error,
    loadMore,
    refresh,
  } = useAllPhotos({
    ...dayFilter,
    bodyPart: bodyPart === 'all' ? undefined : bodyPart,
    patientId: patientId === 'all' ? undefined : patientId,
    hasAttachments: attachments === 'any' ? undefined : attachments === 'with',
    includeDeleted: clinician?.preferences.showDeletedPhotos ?? false,
  });
  const { patients } = usePatients({ includeArchived: true });

  const hasFilters =
    selectedDate !== undefined ||
    bodyPart !== 'all' ||
    patientId !== 'all' ||
    attachments !== 'any' ||
    seriesFocus !== null;

  function clearFilters() {
    setSelectedDate(undefined);
    setBodyPart('all');
    setPatientId('all');
    setAttachments('any');
    setSeriesFocus(null);
  }

  const selection = useMemo(
    () => photos.filter((p) => selectedIds.has(p.id)),
    [photos, selectedIds],
  );

  // Escape deselects and leaves a series focus — the manual way out of a
  // half-built link drop or a stack-filtered gallery. An Escape already
  // consumed by an open dialog (defaultPrevented) leaves everything alone,
  // and clearing claims the Escape (preventDefault) so the dashboard's
  // escape-back steps up the hierarchy on the NEXT press only.
  useEffect(() => {
    if (selectedIds.size === 0 && !seriesFocus) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        setSelectedIds(new Set());
        anchorIdRef.current = null;
        setSeriesFocus(null);
        e.preventDefault();
        // The last ⌘/Ctrl-clicked tile keeps focus after the clear, and
        // Chromium paints its :focus-visible ring from the Escape keydown
        // itself — same colour as the selection ring (--ring is --primary),
        // so the tile reads as "one still selected". Release it too.
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.hasAttribute('data-photo-id')) {
          active.blur();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedIds.size, seriesFocus]);

  function toggleSelected(id: string, selected: boolean) {
    // The anchor follows the last tile picked (⌘/Ctrl-click, band sweep), so
    // the next Shift-click extends from there; losing the anchor tile drops it.
    anchorIdRef.current = selected ? id : anchorIdRef.current === id ? null : anchorIdRef.current;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** Shift-click: select everything from the anchor to this tile (display
      order), unioned on top of the selection, then re-anchor here. */
  function handleRangeSelect(photo: PhotoRecord) {
    const range = rangeSelectIds(
      photos.map((p) => p.id),
      anchorIdRef.current,
      photo.id,
    );
    anchorIdRef.current = photo.id;
    if (range.length === 0) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of range) next.add(id);
      return next;
    });
  }

  function handlePhotoClick(photo: PhotoRecord) {
    setActivePhoto(photo);
    setDialogOpen(true);
  }

  /** Opens capture for a review follow-up — prefilled with the original's
      location and linked to it via a shared lesion series on save. */
  function handleSnapReviewPhoto() {
    if (!activePhoto) return;
    openCapture(
      reviewFollowUpCapture(activePhoto, {
        patientName: photos.find((p) => p.id === activePhoto.id)?.patientName,
        onSaved: refresh,
      }),
    );
  }

  return (
    <div className="container mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-10">
      <PageHeader
        title="Photos"
        description="Browse every capture across all patients."
        actions={
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <Upload className="size-4" />
              Import
            </Button>
            <Button onClick={() => openCapture()}>
              <Camera className="size-4" />
              Capture
            </Button>
          </div>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[280px_1fr]">
        {/* Filter rail */}
        <aside className="space-y-4">
          {/* gap-3: Card's default gap-6 leaves a 36px void between the
              title and calendar inside this compact rail. */}
          <Card className="gap-3">
            <CardHeader className="pb-0">
              <CardTitle className="text-sm">Date</CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {/* Smaller cells so the calendar fits and centres inside the
                  280px filter rail (default 32px cells overflow the card).
                  The 28px cap keeps the rem-scaled cell size from outgrowing
                  the fixed rail at the 130% interface-scale ceiling. */}
              <Calendar
                mode="single"
                selected={selectedDate}
                onSelect={setSelectedDate}
                className="mx-auto [--cell-size:min(--spacing(7),28px)]"
              />
              {selectedDate && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-2 w-full"
                  onClick={() => setSelectedDate(undefined)}
                >
                  Clear date
                </Button>
              )}
            </CardContent>
          </Card>

          <Card className="gap-3">
            <CardHeader className="pb-0">
              <CardTitle className="text-sm">Filters</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-0">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">Body part</label>
                <Select
                  value={bodyPart}
                  onValueChange={(v) => setBodyPart(v as BodyPart | 'all')}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="All body parts" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All body parts</SelectItem>
                    {BODY_PARTS.map((part) => (
                      <SelectItem key={part} value={part}>
                        {BodyPartLabels[part]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">Patient</label>
                <Select
                  value={patientId}
                  onValueChange={(v) => setPatientId(v)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="All patients" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All patients</SelectItem>
                    {patients.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">Attachments</label>
                <Select
                  value={attachments}
                  onValueChange={(v) => setAttachments(v as 'any' | 'with' | 'without')}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Attachments" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">All photos</SelectItem>
                    <SelectItem value="with">With attachments</SelectItem>
                    <SelectItem value="without">Without attachments</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {hasFilters && (
                <Button variant="outline" size="sm" className="w-full" onClick={clearFilters}>
                  <FilterX className="size-4" />
                  Clear filters
                </Button>
              )}
            </CardContent>
          </Card>
        </aside>

        {/* Results */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <p className="text-sm text-muted-foreground">
              {total} {total === 1 ? 'photo' : 'photos'}
              {hasMore && ` · showing ${photos.length}`}
            </p>
          </div>

          {isLoading ? (
            <div className="grid auto-rows-[170px] grid-cols-2 gap-3 sm:auto-rows-[200px] md:grid-cols-4">
              {Array.from({ length: 7 }).map((_, i) => (
                <Skeleton
                  key={i}
                  className={i === 0 ? 'col-span-2 row-span-2 rounded-xl' : 'rounded-xl'}
                />
              ))}
            </div>
          ) : error ? (
            <EmptyState
              icon={Images}
              title="Couldn’t load photos"
              description={error.message}
              action={
                <Button variant="outline" onClick={() => void refresh()}>
                  Try again
                </Button>
              }
            />
          ) : photos.length === 0 ? (
            <EmptyState
              icon={hasFilters ? FilterX : Images}
              title={hasFilters ? 'No photos match' : 'No photos yet'}
              description={
                hasFilters
                  ? 'Try widening your filters.'
                  : 'Capture a photo to start building the library.'
              }
              action={
                hasFilters ? (
                  <Button variant="outline" onClick={clearFilters}>
                    Clear filters
                  </Button>
                ) : (
                  <div className="flex gap-2">
                    <Button variant="outline" onClick={() => setImportOpen(true)}>
                      <Upload className="size-4" />
                      Import photos
                    </Button>
                    <Button onClick={() => openCapture()}>
                      <Camera className="size-4" />
                      Capture photo
                    </Button>
                  </div>
                )
              }
            />
          ) : (
            <>
              {seriesFocus && (
                <div className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
                  <span>
                    Filtered to series{' '}
                    <span className="font-semibold text-foreground">“{seriesFocus}”</span>
                  </span>
                  <Button variant="outline" size="sm" onClick={() => setSeriesFocus(null)}>
                    Show all photos
                  </Button>
                </div>
              )}
              <PhotoBento
                photos={seriesFocus ? photos.filter((p) => p.lesionGroup === seriesFocus) : photos}
                onPhotoClick={handlePhotoClick}
                selection={selection}
                onSelectionChange={(photo, selected) => toggleSelected(photo.id, selected)}
                onRangeSelect={handleRangeSelect}
                onSaved={() => setSelectedIds(new Set())}
                onStackClick={setSeriesFocus}
                seriesFocus={seriesFocus}
              />
              {selection.length > 0 && (
                <PhotoBulkActions
                  selection={selection}
                  onClear={() => setSelectedIds(new Set())}
                  onDeleted={() => void refresh()}
                />
              )}
              {photos.length > 1 && (
                <p className="mt-3 text-xs text-muted-foreground">
                  Tip: ⌘-click (Ctrl on Windows) photos to select several — Shift-click a second
                  photo to grab everything between, or Ctrl-drag a box — then drag one onto another
                  to link them as one series, or Delete on the floating bar to remove them. Escape
                  (or a click on empty space) clears the selection.
                </p>
              )}
              {hasMore && (
                <div className="mt-6 flex justify-center">
                  <Button variant="outline" onClick={loadMore} disabled={isLoading}>
                    Load more ({total - photos.length} remaining)
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <PhotoDetailDialog
        photo={activePhoto}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onChanged={refresh}
        onOpenPhoto={handlePhotoClick}
        onSnapReviewPhoto={handleSnapReviewPhoto}
      />

      <ImportPhotosDialog open={importOpen} onOpenChange={setImportOpen} onImported={refresh} />
    </div>
  );
}
