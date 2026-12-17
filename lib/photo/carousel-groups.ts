/**
 * Pure grouping for the photos carousel view (PhotoCarouselView) — split
 * out of the component so scripts/self-check-photo-carousel.mjs can run
 * the real logic under Node's type stripping, the way import-utils does
 * for the bulk import. No runtime imports, no React.
 */

import type { PhotoRecord } from '@/types/photo';

/** Oldest → newest by capture time (the chronology strip's order). */
export function sortOldestFirst(photos: PhotoRecord[]): PhotoRecord[] {
  return [...photos].sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
}

/** One row of the grouped carousel. */
export interface CarouselMonth {
  /** Calendar key (`year-month`) — stable React key. */
  key: string;
  /** A capture date inside the month — supplies the MMMM yyyy label. */
  labelDate: Date;
  /** The month's photos, oldest → newest. */
  photos: PhotoRecord[];
}

/**
 * Group chronologically-sorted photos into calendar-month buckets, newest
 * month first (the grouped carousel's top row is the most recent month).
 * Calendar months are per year — Januaries from different years never merge.
 */
export function monthBuckets(photos: PhotoRecord[]): CarouselMonth[] {
  const buckets = new Map<string, CarouselMonth>();
  for (const photo of sortOldestFirst(photos)) {
    const at = photo.capturedAt;
    const key = `${at.getFullYear()}-${at.getMonth()}`;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.photos.push(photo);
    } else {
      buckets.set(key, { key, labelDate: at, photos: [photo] });
    }
  }
  return [...buckets.values()].reverse();
}
