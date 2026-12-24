/**
 * PhotoTimeline Component
 *
 * Photos for a patient through one of two layouts, picked with the toolbar's
 * view toggle: the bento grid (default — newest first, newest photo featured
 * 2×2) or the big-thumbnail carousel (thumb clicks compare each photo with
 * its predecessor, like the chronology strip it replaces). Both follow the
 * same filter bar — body part, attachments and a "jump to date" calendar
 * filter — and the Sort control orders both galleries (photo-sort;
 * persisted as the photosSort preference). Series have no dropdown: the
 * bento stacks photos that share a series (photo-stacks) and clicking a
 * stack filters the galleries to it — the focus banner (or Escape) shows
 * everything again.
 */

'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { format } from 'date-fns';
import {
  ArrowDownUp,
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
import { PHOTO_SORT_OPTIONS, sortPhotos, type PhotoSort } from '@/lib/photo/photo-sort';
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
  /** Compare affordance: handed down to every bento tile's hover overlay and
      used as the carousel view's thumbnail click (the big strip is the
      chronology strip's compare-at-a-glance behaviour at thumbnail size). */
  onCompare?: (photo: PhotoRecord) => void;
  /** Fires on mount and whenever the filters change (all-off included).
      The patient page carries it to the case report so the report — and its
      print — cover exactly the photos the grid is showing. */
  onFilterChange?: (filter: TimelineFilter) => void;
  /** Bento grid (default) or big-thumbnail carousel. */
  view?: 'bento' | 'carousel';
  /** Carousel only: one row per month instead of one continuous strip. */
  groupByMonth?: boolean;
  /** Gallery order for both layouts — the toolbar's Sort control. A
      persisted preference, so the control reads the persisted value. */
  sort?: PhotoSort;
  onSortChange?: (sort: PhotoSort) => void;
  /** Present when the layout is a persisted preference — shows the toolbar
      view toggle. The page owns the persistence, like patientsView. */
  onViewChange?: (view: 'bento' | 'carousel') => void;
  onGroupByMonthChange?: (grouped: boolean) => void;
  /** Fired when bulk actions (e.g. multi-select delete) changed the photo
      set, so the page can refresh its data. */
  onPhotosChanged?: () => void;
}

export function PhotoTimeline({
  photos,
  onPhotoClick,
  showFilter = true,
  onCompare,
  onFilterChange,
  view = 'bento',
  groupByMonth = false,
  sort = 'capture-newest',
  onSortChange,
  onViewChange,
  onGroupByMonthChange,
  onPhotosChanged,
}: PhotoTimelineProps) {
  const [bodyPartFilter, setBodyPartFilter] = useState<BodyPart | 'all'>('all');
  const [attachmentsFilter, setAttachmentsFilter] = useState<'all' | 'with' | 'without'>('all');
  // The series the galleries are filtered to — set by clicking a bento stack
  // (the visual replacement for the series dropdown), cleared with the
  // banner's Show-all or Escape.
  const [seriesFocus, setSeriesFocus] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date | undefined>();
  // ⌘/Ctrl multi-select feeding drag-the-selection linking. Held as ids;
  // resolved against the filtered set so filtered-out tiles drop out of the
  // carry instead of silently linking from another filter's context.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  // The last-picked tile — Shift-click extends the selection from here.
  const anchorIdRef = useRef<string | null>(null);

  const filter = useMemo<TimelineFilter>(
    () => ({
      series: seriesFocus,
      bodyPart: bodyPartFilter === 'all' ? null : bodyPartFilter,
      attachments: attachmentsFilter,
      date: selectedDate ?? null,
    }),
    [seriesFocus, bodyPartFilter, attachmentsFilter, selectedDate],
  );

  const filteredPhotos = useMemo(
    () => sortPhotos(applyTimelineFilter(photos, filter), sort),
    [photos, filter, sort],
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
    seriesFocus !== null ||
    bodyPartFilter !== 'all' ||
    attachmentsFilter !== 'all' ||
    selectedDate !== undefined;

  if (filteredPhotos.length === 0 && hasActiveFilters) {
    return (
      <div className="space-y-4">
        {showFilter && (
          <FilterBar
            bodyPart={bodyPartFilter}
            onBodyPartChange={setBodyPartFilter}
            selectedDate={selectedDate}
            onDateChange={setSelectedDate}
            attachments={attachmentsFilter}
            onAttachmentsChange={setAttachmentsFilter}
            count={0}
            view={view}
            onViewChange={onViewChange}
            groupByMonth={groupByMonth}
            onGroupByMonthChange={onGroupByMonthChange}
            sort={sort}
            onSortChange={onSortChange}
            onClearSeriesFocus={() => setSeriesFocus(null)}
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
                setAttachmentsFilter('all');
                setSelectedDate(undefined);
                setSeriesFocus(null);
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
          attachments={attachmentsFilter}
          onAttachmentsChange={setAttachmentsFilter}
          count={filteredPhotos.length}
          view={view}
          onViewChange={onViewChange}
          groupByMonth={groupByMonth}
          onGroupByMonthChange={onGroupByMonthChange}
          sort={sort}
          onSortChange={onSortChange}
          onClearSeriesFocus={() => setSeriesFocus(null)}
        />
      )}
      {seriesFocus && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span>
            Filtered to series{' '}
            <span className="font-semibold text-foreground">“{seriesFocus}”</span>
          </span>
          <Button variant="outline" size="sm" onClick={() => setSeriesFocus(null)}>
            Show all photos
          </Button>
        </div>
      )}
      {view === 'carousel' ? (
        // The carousel is the browsing strip: its thumb click compares the
        // photo with its predecessor (the chronology strip's behaviour —
        // this view renders instead of that strip), not the detail dialog.
        <PhotoCarouselView
          photos={filteredPhotos}
          onPhotoClick={(photo) => (onCompare ?? onPhotoClick)?.(photo)}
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
            onStackClick={setSeriesFocus}
            seriesFocus={seriesFocus}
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
  attachments,
  onAttachmentsChange,
  count,
  view,
  onViewChange,
  groupByMonth,
  onGroupByMonthChange,
  sort,
  onSortChange,
  onClearSeriesFocus,
}: {
  bodyPart: BodyPart | 'all';
  onBodyPartChange: (next: BodyPart | 'all') => void;
  selectedDate?: Date;
  onDateChange: (next: Date | undefined) => void;
  attachments: 'all' | 'with' | 'without';
  onAttachmentsChange: (next: 'all' | 'with' | 'without') => void;
  count: number;
  view: 'bento' | 'carousel';
  onViewChange?: (view: 'bento' | 'carousel') => void;
  groupByMonth: boolean;
  onGroupByMonthChange?: (grouped: boolean) => void;
  sort: PhotoSort;
  onSortChange?: (sort: PhotoSort) => void;
  onClearSeriesFocus?: () => void;
}) {
  const hasFilters =
    bodyPart !== 'all' || attachments !== 'all' || selectedDate !== undefined;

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
              onAttachmentsChange('all');
              onDateChange(undefined);
              onClearSeriesFocus?.();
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
          {/* Sort is an order, not a filter — it sits with the layout
              controls it orders, and both views follow it. Fixed width
              (house rule) so a change of order never reflows the row. */}
          {onSortChange && (
            <Select value={sort} onValueChange={(v) => onSortChange(v as PhotoSort)}>
              <SelectTrigger className="w-[190px]" aria-label="Sort photos">
                <ArrowDownUp className="size-4 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PHOTO_SORT_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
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
