/**
 * Pure grouping for the bento's series stacks (PhotoBento) — photos sharing
 * a lesion series stop scattering across the grid and render as one stacked
 * pile; clicking the pile filters the gallery to that series. Split out so
 * scripts/self-check-photo-organise.mjs can run the real logic under Node's
 * type stripping, the way carousel-groups does. No runtime imports, no
 * React.
 */

import type { PhotoRecord } from '@/types/photo';

/** One series' photos — carried so the anchor tile can show the count. */
export interface PhotoStack {
  /** The series name (the photos' lesionGroup value). */
  series: string;
  /** The series' photos in this view (display order). */
  photos: PhotoRecord[];
  /** The tile the grid shows: the member that sorts first in the gallery's
      display order. */
  anchor: PhotoRecord;
}

/** What the bento renders: a lone photo tile, or a tile carrying its
    series' stack. */
export interface PhotoUnit {
  photo: PhotoRecord;
  /** Non-null when `photo` anchors a series stack; the stack's other
      members are absorbed and do not render as tiles of their own. */
  stack: PhotoStack | null;
}

/**
 * Group a gallery's (already filtered, already sorted) photos into render
 * units. A series with ≥2 photos in view becomes ONE unit — its first
 * member in display order anchors the tile, the rest are absorbed — while
 * everything else (unlinked photos, series reduced to one photo by the
 * filters) stays a plain tile. Units keep the display order: each unit sits
 * where its first member appears, so the Sort control keeps governing the
 * grid.
 *
 * While a series is in focus (the click-to-filter state), the gallery
 * already shows just that series — `focusSeries` renders every photo as a
 * plain tile instead of collapsing it into one meta-stack.
 */
export function groupIntoUnits(
  photos: PhotoRecord[],
  { focusSeries }: { focusSeries?: string | null } = {},
): PhotoUnit[] {
  if (focusSeries) {
    return photos.map((photo) => ({ photo, stack: null }));
  }
  const counts = new Map<string, number>();
  for (const photo of photos) {
    if (photo.lesionGroup) {
      counts.set(photo.lesionGroup, (counts.get(photo.lesionGroup) ?? 0) + 1);
    }
  }
  const emitted = new Set<string>();
  const units: PhotoUnit[] = [];
  for (const photo of photos) {
    const series = photo.lesionGroup;
    if (!series || (counts.get(series) ?? 0) < 2) {
      units.push({ photo, stack: null });
      continue;
    }
    // A series already anchored: this member is absorbed — it must not
    // render as a tile of its own.
    if (emitted.has(series)) continue;
    emitted.add(series);
    // ponytail: O(n²) over the gallery via this filter — patient galleries
    // are hundreds, not tens of thousands; upgrade to a prebuilt series map
    // if that ever changes.
    units.push({
      photo,
      stack: {
        series,
        photos: photos.filter((p) => p.lesionGroup === series),
        anchor: photo,
      },
    });
  }
  return units;
}
