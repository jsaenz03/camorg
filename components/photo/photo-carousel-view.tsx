/**
 * PhotoCarouselView
 *
 * The photos page's second layout, alongside the bento: big thumbnails on
 * horizontal rows in the toolbar's chosen order (see photo-sort) — a click
 * opens compare (the photo beside its predecessor, the same behaviour the
 * chronology strip's thumbnails have in the bento view). The 16rem thumbnail
 * size is deliberate: big enough to eyeball differences between neighbouring
 * photos without opening compare. "Group by month" renders one row per month
 * (newest month on top); ungrouped is one continuous strip whose rows are
 * rendered in chunks that extend as you scroll right, so a long history
 * doesn't export every thumbnail up front.
 *
 * Thumbnail metadata (review dot + capture date) mirrors the chronology
 * strip, including the text alternative on the button so the review alert
 * never rides on colour alone.
 *
 * The rows carry their own scroll affordances (CarouselRow): press-and-drag
 * scrubbing and a vertical wheel that scrolls the row while hovering it —
 * without them a desktop mouse without a tilt wheel has no way in.
 */

'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { format } from 'date-fns';
import { Loader2 } from 'lucide-react';
import type { PhotoRecord } from '@/types/photo';
import { bodyPartDisplayLabel } from '@/types/body-part';
import { photoService } from '@/lib/services/photo-service';
import { useBranding } from '@/components/branding-boot';
import { photoReviewStatus } from '@/lib/utils/photo-review';
import { formatCaptureDate } from '@/lib/utils/date-formatting';
import { monthBuckets } from '@/lib/photo/carousel-groups';
import { useScrubScroll } from '@/lib/hooks/use-scrub-scroll';
import { cn } from '@/lib/utils';

/** Thumbnails handed out per chunk in the ungrouped strip. */
const CHUNK_SIZE = 48;

interface PhotoCarouselViewProps {
  /** Photos in their display order — the host sorts them (toolbar's Sort
      control); the rows read left → right in exactly that order. */
  photos: PhotoRecord[];
  /** Clicking a thumbnail — the host opens compare on the photo (it vs its
      predecessor, routed through PhotoTimeline's compare handler). */
  onPhotoClick: (photo: PhotoRecord) => void;
  /** One row per month (newest on top) instead of one continuous strip. */
  groupByMonth: boolean;
  className?: string;
}

function CarouselThumb({
  photo,
  onOpen,
  reviewNote,
}: {
  photo: PhotoRecord;
  onOpen: (photo: PhotoRecord) => void;
  /** " — Review overdue" / " — Review due" when the dot is coloured; the
      text alternative so the alert never rides on colour alone. */
  reviewNote?: string;
}) {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);

  // Same thumbnail path as the bento tiles and strip thumbs (share the
  // thumb cache).
  useEffect(() => {
    let mounted = true;
    photoService
      .exportPhotoAsDataUrl(photo.id, true)
      .then((url) => {
        if (mounted) setThumbUrl(url);
      })
      .catch(() => {
        if (mounted) setThumbUrl(null);
      });
    return () => {
      mounted = false;
    };
  }, [photo.id]);

  return (
    <button
      type="button"
      onClick={() => onOpen(photo)}
      title={`${formatCaptureDate(photo.capturedAt)} — compare with the previous photo${reviewNote ?? ''}`}
      aria-label={`Compare the photo of ${bodyPartDisplayLabel(photo.bodyPart, photo.laterality)} captured ${formatCaptureDate(photo.capturedAt)} with the previous one${reviewNote ?? ''}`}
      className="group relative size-64 shrink-0 overflow-hidden rounded-lg border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      {thumbUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- data URL from the encrypted store, nothing for next/image to optimise
        <img
          src={thumbUrl}
          alt=""
          draggable={false}
          loading="lazy"
          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </span>
      )}
    </button>
  );
}

/**
 * One horizontally scrollable row of thumbnails — the scroll affordances
 * (drag scrubbing, wheel-on-hover) live in useScrubScroll, shared with the
 * chronology strip.
 */
function CarouselRow({
  resetKey,
  children,
}: {
  /** Change → the row snaps back to its head (a filter switch can shrink
      the strip, leaving a stale scrollLeft mid-row or past the end). */
  resetKey?: unknown;
  children: ReactNode;
}) {
  const { ref, onPointerDown, onClickCapture } = useScrubScroll({ resetKey });
  return (
    // py leaves room for focus rings: overflow-x clips vertically.
    <div
      ref={ref}
      data-scrub-row
      onPointerDown={onPointerDown}
      onClickCapture={onClickCapture}
      className="-mb-1.5 cursor-grab overflow-x-auto py-1.5"
    >
      {children}
    </div>
  );
}

function ReviewDot({ cue }: { cue: 'overdue' | 'due-soon' | 'none' }) {
  return (
    <span
      aria-hidden
      className={cn(
        'size-2 shrink-0 rounded-full border-2',
        cue === 'overdue'
          ? 'border-destructive bg-destructive'
          : cue === 'due-soon'
            ? 'border-amber-500 bg-amber-500'
            : 'border-primary bg-background',
      )}
    />
  );
}

export function PhotoCarouselView({
  photos,
  onPhotoClick,
  groupByMonth,
  className,
}: PhotoCarouselViewProps) {
  const { reviewWarningDays } = useBranding();

  // The rows read left → right in the host's display order — the toolbar's
  // Sort control picks it (capture date, date added, body part, series).
  const ordered = photos;

  // One row per calendar month, newest month on top; within a row the
  // display order is kept (see carousel-groups).
  const months = useMemo(() => monthBuckets(ordered), [ordered]);

  // The ungrouped strip mounts its rows in chunks — the IntersectionObserver
  // sentinel at the row's end extends the chunk as it scrolls into view.
  const [chunkCount, setChunkCount] = useState(1);
  const sentinelRef = useRef<HTMLLIElement | null>(null);
  const visibleCount = Math.min(chunkCount * CHUNK_SIZE, ordered.length);

  // A new photo set (filters changed) restarts the strip from its head.
  useEffect(() => {
    setChunkCount(1);
  }, [photos]);

  const canExtend = !groupByMonth && visibleCount < ordered.length;

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!canExtend || !sentinel) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setChunkCount((c) => c + 1);
      }
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [canExtend]);

  if (ordered.length === 0) return null;

  const visible = ordered.slice(0, visibleCount);

  const renderItems = (items: PhotoRecord[]) =>
    items.map((photo) => {
      // Same derivation and colours as the bento tile's review badge and
      // the chronology strip's dot.
      const reviewCue = photoReviewStatus(photo.reviewDueAt, {
        warningDays: reviewWarningDays,
      });
      const reviewNote =
        reviewCue === 'overdue'
          ? ' — Review overdue'
          : reviewCue === 'due-soon'
            ? ' — Review due'
            : '';
      return (
        <li key={photo.id} className="flex w-64 shrink-0 flex-col items-center gap-1.5">
          <CarouselThumb photo={photo} onOpen={onPhotoClick} reviewNote={reviewNote} />
          <span className="flex items-center gap-1.5">
            <ReviewDot cue={reviewCue} />
            <time
              dateTime={format(photo.capturedAt, 'yyyy-MM-dd')}
              title={formatCaptureDate(photo.capturedAt)}
              className="whitespace-nowrap text-xs text-muted-foreground"
            >
              {format(photo.capturedAt, 'd/M/yy')}
            </time>
          </span>
        </li>
      );
    });

  return (
    <div className={cn('space-y-6', className)}>
      {groupByMonth ? (
        months.map((month) => (
          <section key={month.key}>
            <h3 className="text-sm font-semibold">
              {format(month.labelDate, 'MMMM yyyy')}{' '}
              <span className="font-normal text-muted-foreground">
                ({month.photos.length} {month.photos.length === 1 ? 'photo' : 'photos'})
              </span>
            </h3>
            <CarouselRow>
              <ol className="flex w-max items-start gap-3">{renderItems(month.photos)}</ol>
            </CarouselRow>
          </section>
        ))
      ) : (
        <section>
          <CarouselRow resetKey={photos}>
            <ol className="flex w-max items-start gap-3">
              {renderItems(visible)}
              {canExtend && (
                <li
                  ref={sentinelRef}
                  aria-hidden
                  className="h-64 w-1 shrink-0"
                />
              )}
            </ol>
          </CarouselRow>
        </section>
      )}
    </div>
  );
}
