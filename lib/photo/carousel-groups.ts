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
  /** The month's photos, in the caller's display order. */
  photos: PhotoRecord[];
}

/**
 * Group photos into calendar-month buckets, newest month first (the grouped
 * carousel's top row is the most recent month). Calendar months are per
 * year — Januaries from different years never merge. Within a bucket the
 * input order is kept: the caller sorts first (photo-sort), so rows read in
 * whichever direction the toolbar picked. Buckets order by their newest
 * capture, independent of the input direction.
 */
export function monthBuckets(photos: PhotoRecord[]): CarouselMonth[] {
  const buckets = new Map<
    string,
    { key: string; newest: Date; labelDate: Date; photos: PhotoRecord[] }
  >();
  for (const photo of photos) {
    const at = photo.capturedAt;
    const key = `${at.getFullYear()}-${at.getMonth()}`;
    const bucket = buckets.get(key);
    if (bucket) {
      if (at.getTime() > bucket.newest.getTime()) bucket.newest = at;
      bucket.photos.push(photo);
    } else {
      buckets.set(key, { key, newest: at, labelDate: at, photos: [photo] });
    }
  }
  return [...buckets.values()]
    .sort((a, b) => b.newest.getTime() - a.newest.getTime())
    .map(({ key, labelDate, photos: monthPhotos }) => ({
      key,
      labelDate,
      photos: monthPhotos,
    }));
}
