/**
 * Pure ordering for the photo galleries (bento + carousel rows) — split out
 * so scripts/self-check-photo-organise.mjs can run the real logic under
 * Node's type stripping, the way carousel-groups does. No runtime imports,
 * no React.
 *
 * The toolbar's Sort control picks the order and the choice persists as the
 * `photosSort` preference. The chronology strip ignores it (a chronology is
 * capture order by definition) and the case report orders by capture date
 * for print, so this governs browsing only.
 */

import type { PhotoRecord } from '@/types/photo';

export type PhotoSort =
  | 'capture-newest'
  | 'capture-oldest'
  | 'added-newest'
  | 'body-part'
  | 'series';

/** Toolbar labels, in menu order (also the persisted-preference whitelist
    via isPhotoSort). */
export const PHOTO_SORT_OPTIONS: { value: PhotoSort; label: string }[] = [
  { value: 'capture-newest', label: 'Newest captures first' },
  { value: 'capture-oldest', label: 'Oldest captures first' },
  { value: 'added-newest', label: 'Recently added first' },
  { value: 'body-part', label: 'Body part (A–Z)' },
  { value: 'series', label: 'Lesion series (A–Z)' },
];

export const DEFAULT_PHOTO_SORT: PhotoSort = 'capture-newest';

export function isPhotoSort(value: unknown): value is PhotoSort {
  return PHOTO_SORT_OPTIONS.some((option) => option.value === value);
}

/**
 * Order photos for the galleries. Deterministic: every mode ends in a
 * capture-time tie-break, so equal keys never shuffle between renders.
 */
export function sortPhotos(photos: PhotoRecord[], sort: PhotoSort): PhotoRecord[] {
  const sorted = [...photos];
  switch (sort) {
    case 'capture-newest':
      sorted.sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime());
      break;
    case 'capture-oldest':
      sorted.sort((a, b) => a.capturedAt.getTime() - b.capturedAt.getTime());
      break;
    case 'added-newest':
      // When the photo entered camog, not when it says it was taken —
      // capture dates are editable, so a back-dated capture still sorts
      // under its import time.
      sorted.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      break;
    case 'body-part':
      // Region reads: same part together, A–Z on the stable enum key, an
      // unlabelled part trails, and within a part the story runs
      // oldest → newest.
      sorted.sort((a, b) => {
        if (a.bodyPart === null || b.bodyPart === null) {
          if (a.bodyPart === b.bodyPart) {
            return a.capturedAt.getTime() - b.capturedAt.getTime();
          }
          return a.bodyPart === null ? 1 : -1;
        }
        return (
          a.bodyPart.localeCompare(b.bodyPart) ||
          a.capturedAt.getTime() - b.capturedAt.getTime()
        );
      });
      break;
    case 'series':
      // Series photos stay contiguous (A–Z), the story oldest → newest
      // within a series; unfiled photos trail in capture order.
      sorted.sort((a, b) => {
        if (a.lesionGroup === null || b.lesionGroup === null) {
          if (a.lesionGroup === b.lesionGroup) {
            return a.capturedAt.getTime() - b.capturedAt.getTime();
          }
          return a.lesionGroup === null ? 1 : -1;
        }
        return (
          a.lesionGroup.localeCompare(b.lesionGroup) ||
          a.capturedAt.getTime() - b.capturedAt.getTime()
        );
      });
      break;
  }
  return sorted;
}
