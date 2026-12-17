/**
 * PhotoTimeline Component
 *
 * Photos for a patient through one of two layouts, picked with the toolbar's
 * view toggle: the bento grid (default — newest first, newest photo featured
 * 2×2) or the big-thumbnail carousel (chronological rows, optionally grouped
 * by month). Both follow the same filter bar: body part, series, attachments
 * and a "jump to date" calendar filter.
 */

'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { format } from 'date-fns';
import {
  CalendarRange,
  FilterX,
  GalleryHorizontal,
  Images,
  LayoutGrid,
  Calendar as CalendarIcon,
} from 'lucide-react';
import type { PhotoRecord } from '@/types/photo';
import type { BodyPart } from '@/types/body-part';
import { BodyPartLabels, BODY_PARTS } from '@/types/body-part';
import { applyTimelineFilter, type TimelineFilter } from '@/lib/utils/timeline-filter';
import { rangeSelectIds } from '@/lib/utils/box-select';
import { PhotoBento } from './photo-bento';
import { PhotoBulkActions } from './photo-bulk-actions';
import { PhotoCarouselView } from './photo-carousel-view';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Toggle } from '@/components/ui/toggle';
import { cn } from '@/lib/utils';

interface PhotoTimelineProps {
  photos: PhotoRecord[];
  onPhotoClick?: (photo: PhotoRecord) => void;
  showFilter?: boolean;
  /** Compare affordance handed down to every tile's hover overlay. */
  onCompare?: (photo: PhotoRecord) => void;
  /** Fires on mount and whenever the filters change (all-off included).
      The patient page carries it to the case report so the report — and its
      print — cover exactly the photos the grid is showing. */
  onFilterChange?: (filter: TimelineFilter) => void;
  /** Bento grid (default) or big-thumbnail carousel. */
  view?: 'bento' | 'carousel';
  /** Carousel only: one row per month instead of one continuous strip. */
  groupByMonth?: boolean;
  /** Present when the layout is a persisted preference — shows the toolbar
      view toggle. The page owns the persistence, like patientsView. */
  onViewChange?: (view: 'bento' | 'carousel') => void;
  onGroupByMonthChange?: (grouped: boolean) => void;
  /** Fired when bulk actions (e.g. multi-select delete) changed the photo
      set, so the page can refresh its data. */
  onPhotosChanged?: () => void;
}

/** Select sentinel for the "not in a series" option — never a real series
    name, which is free text and could otherwise collide. */
const SERIES_NONE = '__unlinked__';

export function PhotoTimeline({
  photos,
  onPhotoClick,
  showFilter = true,
  onCompare,
  onFilterChange,
  view = 'bento',
  groupByMonth = false,
  onViewChange,
  onGroupByMonthChange,
  onPhotosChanged,
}: PhotoTimelineProps) {
  const [bodyPartFilter, setBodyPartFilter] = useState<BodyPart | 'all'>('all');
  const [seriesFilter, setSeriesFilter] = useState<string | 'all' | typeof SERIES_NONE>('all');
  const [attachmentsFilter, setAttachmentsFilter] = useState<'all' | 'with' | 'without'>('all');
  const [selectedDate, setSelectedDate] = useState<Date | undefined>();
  // ⌘/Ctrl multi-select feeding drag-the-selection linking. Held as ids;
  // resolved against the filtered set so filtered-out tiles drop out of the
  // carry instead of silently linking from another filter's context.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  // The last-picked tile — Shift-click extends the selection from here.
  const anchorIdRef = useRef<string | null>(null);

  // Lesion series present in the (already access-filtered) photo set.
  const seriesOptions = useMemo(
    () =>
      [...new Set(photos.map((p) => p.lesionGroup).filter((g): g is string => !!g))].sort(
        (a, b) => a.localeCompare(b),
      ),
    [photos],
  );

  const filter = useMemo<TimelineFilter>(
    () => ({
      series: seriesFilter === 'all' || seriesFilter === SERIES_NONE ? null : seriesFilter,
      unlinked: seriesFilter === SERIES_NONE,
      bodyPart: bodyPartFilter === 'all' ? null : bodyPartFilter,
      attachments: attachmentsFilter,
      date: selectedDate ?? null,
    }),
    [seriesFilter, bodyPartFilter, attachmentsFilter, selectedDate],
  );

  const filteredPhotos = useMemo(
    () => applyTimelineFilter(photos, filter),
    [photos, filter],
  );

  // Report the active filter upward — the Report button turns it into the
  // query params that make the case report follow the grid.
  useEffect(() => {
    onFilterChange?.(filter);
  }, [filter, onFilterChange]);

  const selection = useMemo(
    () => filteredPhotos.filter((p) => selectedIds.has(p.id)),
    [filteredPhotos, selectedIds],
  );

  // Escape deselects — the manual way out of a half-built link drop. An
  // Escape already consumed by an open dialog (defaultPrevented) leaves the
  // selection alone, and clearing claims the Escape (preventDefault) so the
  // dashboard's escape-back steps up the hierarchy on the NEXT press only.
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        setSelectedIds(new Set());
        anchorIdRef.current = null;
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
  }, [selectedIds.size]);

  function toggleSelected(photoId: string, selected: boolean) {
    // The anchor follows the last tile picked (⌘/Ctrl-click, band sweep), so
    // the next Shift-click extends from there; losing the anchor tile drops it.
    anchorIdRef.current = selected ? photoId : anchorIdRef.current === photoId ? null : anchorIdRef.current;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (selected) next.add(photoId);
      else next.delete(photoId);
      return next;
    });
  }

  /** Shift-click: select everything from the anchor to this tile (display
      order), unioned on top of the selection, then re-anchor here. */
  function handleRangeSelect(photo: PhotoRecord) {
    const range = rangeSelectIds(
      filteredPhotos.map((p) => p.id),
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

  if (photos.length === 0) {
    return (
      <EmptyState
        icon={Images}
        title="No photos yet"
        description="Capture your first photo to see it here"
      />
    );
  }

  const hasActiveFilters =
    bodyPartFilter !== 'all' || seriesFilter !== 'all' || attachmentsFilter !== 'all' || selectedDate !== undefined;

  if (filteredPhotos.length === 0 && hasActiveFilters) {
    return (
      <div className="space-y-4">
        {showFilter && (
          <FilterBar
            bodyPart={bodyPartFilter}
            onBodyPartChange={setBodyPartFilter}
            selectedDate={selectedDate}
            onDateChange={setSelectedDate}
            series={seriesFilter}
            onSeriesChange={setSeriesFilter}
            seriesOptions={seriesOptions}
            attachments={attachmentsFilter}
            onAttachmentsChange={setAttachmentsFilter}
            count={0}
            view={view}
            onViewChange={onViewChange}
            groupByMonth={groupByMonth}
            onGroupByMonthChange={onGroupByMonthChange}
          />
        )}
        <EmptyState
          icon={FilterX}
          title="No photos found"
          description="No photos match the selected filters"
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setBodyPartFilter('all');
                setSeriesFilter('all');
                setAttachmentsFilter('all');
                setSelectedDate(undefined);
              }}
            >
              Clear filters
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {showFilter && (
        <FilterBar
          bodyPart={bodyPartFilter}
          onBodyPartChange={setBodyPartFilter}
          selectedDate={selectedDate}
          onDateChange={setSelectedDate}
          series={seriesFilter}
          onSeriesChange={setSeriesFilter}
          seriesOptions={seriesOptions}
          attachments={attachmentsFilter}
          onAttachmentsChange={setAttachmentsFilter}
          count={filteredPhotos.length}
          view={view}
          onViewChange={onViewChange}
          groupByMonth={groupByMonth}
          onGroupByMonthChange={onGroupByMonthChange}
        />
      )}
      {view === 'carousel' ? (
        <PhotoCarouselView
          photos={filteredPhotos}
          onPhotoClick={(photo) => onPhotoClick?.(photo)}
          groupByMonth={groupByMonth}
        />
      ) : (
        <>
          <PhotoBento
            photos={filteredPhotos}
            onPhotoClick={onPhotoClick}
            selection={selection}
            onSelectionChange={(photo, selected) => toggleSelected(photo.id, selected)}
            onRangeSelect={handleRangeSelect}
            onSaved={() => setSelectedIds(new Set())}
            onCompare={onCompare}
          />
          {selection.length > 0 && (
            <PhotoBulkActions
              selection={selection}
              onClear={() => setSelectedIds(new Set())}
              onDeleted={() => onPhotosChanged?.()}
            />
          )}
          {filteredPhotos.length > 1 && (
            <p className="text-xs text-muted-foreground">
              Tip: ⌘-click (Ctrl on Windows) photos to select several — Shift-click a second photo
              to grab everything between, or Ctrl-drag a box — then drag one onto another to link
              them as one series, or Delete on the floating bar to remove them. Escape (or a click
              on empty space) clears the selection.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function FilterBar({
  bodyPart,
  onBodyPartChange,
  onDateChange,
  selectedDate,
  series,
  onSeriesChange,
  seriesOptions,
  attachments,
  onAttachmentsChange,
  count,
  view,
  onViewChange,
  groupByMonth,
  onGroupByMonthChange,
}: {
  bodyPart: BodyPart | 'all';
  onBodyPartChange: (next: BodyPart | 'all') => void;
  selectedDate?: Date;
  onDateChange: (next: Date | undefined) => void;
  series: string | 'all' | typeof SERIES_NONE;
  onSeriesChange: (next: string | 'all' | typeof SERIES_NONE) => void;
  seriesOptions: string[];
  attachments: 'all' | 'with' | 'without';
  onAttachmentsChange: (next: 'all' | 'with' | 'without') => void;
  count: number;
  view: 'bento' | 'carousel';
  onViewChange?: (view: 'bento' | 'carousel') => void;
  groupByMonth: boolean;
  onGroupByMonthChange?: (grouped: boolean) => void;
}) {
  const hasFilters =
    bodyPart !== 'all' || series !== 'all' || attachments !== 'all' || selectedDate !== undefined;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      <h2 className="text-lg font-semibold">
        Timeline{' '}
        <span className="text-muted-foreground">
          ({count} {count === 1 ? 'photo' : 'photos'})
        </span>
      </h2>

      {/* Column 1: the filter controls, left-aligned; they wrap among
          themselves on narrow windows instead of overflowing. */}
      <div className="flex flex-wrap items-center gap-2">
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className={cn(selectedDate && 'border-primary text-primary')}
            >
              <CalendarIcon className="size-4" />
              {selectedDate ? format(selectedDate, 'd MMM yyyy') : 'Date'}
            </Button>
          </PopoverTrigger>
          {/* Clamped to the space below the trigger so a short window scrolls
              the calendar inside the popover instead of running it off-screen
              (same containment as the DOB and capture-date pickers). */}
          <PopoverContent
            className="w-auto max-h-(--radix-popover-content-available-height) overflow-y-auto p-0"
            align="end"
          >
            <Calendar
              mode="single"
              selected={selectedDate}
              onSelect={onDateChange}
            />
          </PopoverContent>
        </Popover>

        {seriesOptions.length > 0 && (
          <Select value={series} onValueChange={onSeriesChange}>
            <SelectTrigger className="w-[180px]">
              <SelectValue placeholder="Lesion series" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All lesion series</SelectItem>
              <SelectItem value={SERIES_NONE}>Not in a series</SelectItem>
              {seriesOptions.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Select value={bodyPart} onValueChange={(v) => onBodyPartChange(v as BodyPart | 'all')}>
          <SelectTrigger className="w-[180px]">
            <SelectValue placeholder="Body part" />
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

        <Select value={attachments} onValueChange={(v) => onAttachmentsChange(v as 'all' | 'with' | 'without')}>
          <SelectTrigger className="w-[180px]">
            <SelectValue placeholder="Attachments" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All photos</SelectItem>
            <SelectItem value="with">With attachments</SelectItem>
            <SelectItem value="without">Without attachments</SelectItem>
          </SelectContent>
        </Select>

        {hasFilters && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              onBodyPartChange('all');
              onSeriesChange('all');
              onAttachmentsChange('all');
              onDateChange(undefined);
            }}
          >
            <FilterX className="size-4" />
            Clear
          </Button>
        )}
      </div>

      {/* Column 2: layout options, not filters — their own right-aligned
          group so they never crowd in with the filter controls. The ml-auto
          pins them to the bar's right edge on wide AND wrapped layouts.
          Group-by-month leads (and only shows in the carousel, whose photos
          it arranges). Grouping is a preference too, so the same failed-save
          semantics apply: the controls read the persisted value. */}
      {onViewChange && (
        <div className="ml-auto flex items-center gap-2">
          {view === 'carousel' && onGroupByMonthChange && (
            <Toggle
              size="sm"
              pressed={groupByMonth}
              onPressedChange={onGroupByMonthChange}
              aria-label="Group photos by month"
            >
              <CalendarRange className="size-4" />
              Group by month
            </Toggle>
          )}
          <Tabs value={view} onValueChange={(v) => onViewChange(v as 'bento' | 'carousel')}>
            <TabsList>
              <TabsTrigger value="bento" aria-label="Bento grid view">
                <LayoutGrid className="size-4" />
                Bento
              </TabsTrigger>
              <TabsTrigger value="carousel" aria-label="Carousel view">
                <GalleryHorizontal className="size-4" />
                Carousel
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      )}
    </div>
  );
}
