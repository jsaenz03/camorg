#!/usr/bin/env node
/**
 * Self-check for the photos carousel view (PhotoCarouselView) — runs the
 * REAL lib/photo/carousel-groups.ts (Node's type stripping loads the .ts
 * directly, so no mirror drift is possible) and asserts the grouping rules:
 * oldest→newest ordering, calendar-month bucketing (per year, never merged
 * across years), newest month on top. Source pins carry the parts that only
 * exist in the component/WebKit layer: the fixed-size thumb whose img keeps
 * a resolvable height, the chunked infinite scroll, the mouse-drag/wheel
 * scroll affordances, and the DropZone
 * contract every upload dropzone leans on (depth counter, stopPropagation
 * so PhotoUpload's window-level drop can't double-fire, preventDefault so
 * drop can fire at all).
 *
 * Run: node scripts/self-check-photo-carousel.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { monthBuckets, sortOldestFirst } from '../lib/photo/carousel-groups.ts';

/** Minimal stand-in — grouping only touches capturedAt (and ids for keys). */
function photo(id, capturedAt) {
  return { id, capturedAt: new Date(capturedAt) };
}

const d = (s) => Date.parse(s);

// 1. Ordering: capture time, oldest → newest, input order irrelevant.
const shuffled = [photo('c', d('2026-03-02T09:00:00')), photo('a', d('2025-12-31T10:00:00')), photo('b', d('2026-01-15T10:00:00'))];
assert.deepEqual(sortOldestFirst(shuffled).map((p) => p.id), ['a', 'b', 'c']);
assert.equal(sortOldestFirst([]).length, 0, 'empty set sorts to empty');

// 2. Bucketing: consecutive chronological photos share a calendar month;
//    the same month across YEARS is a different bucket; newest month first.
//    Within a bucket the input order is kept (the caller sorts — photo-sort
//    — and the rows read in that direction), so feed it sorted input the way
//    the view does.
const buckets = monthBuckets(
  sortOldestFirst([
    photo('1', d('2026-03-28T10:00:00')),
    photo('2', d('2026-03-02T09:00:00')), // older within March, bucket still March
    photo('3', d('2026-04-01T10:00:00')),
    photo('4', d('2025-03-15T10:00:00')), // March of the previous year
    photo('5', d('2026-03-29T23:59:00')),
  ]),
);
assert.deepEqual(
  buckets.map((b) => b.key),
  ['2026-3', '2026-2', '2025-2'],
  'newest month on top; months never merge across years (keys are 0-based months)',
);
assert.deepEqual(
  buckets[0].photos.map((p) => p.id),
  ['3'],
  'April bucket holds only the April photo',
);
assert.deepEqual(
  buckets[1].photos.map((p) => p.id),
  ['2', '1', '5'],
  'within a month, oldest → newest',
);
assert.equal(buckets[1].photos.length, 3);
assert.equal(buckets[1].labelDate.getTime(), d('2026-03-02T09:00:00'), 'label date is the bucket first in view order');
// Newest-first input (the toolbar's default direction): months stay newest
// first, but each month's row now reads newest → oldest.
const bucketsNewestFirst = monthBuckets(
  [...buckets[1].photos].sort((a, b) => b.capturedAt.getTime() - a.capturedAt.getTime()),
);
assert.deepEqual(
  bucketsNewestFirst[0].photos.map((p) => p.id),
  ['5', '1', '2'],
  'within a month, input order is kept (newest → oldest here)',
);
assert.equal(bucketsNewestFirst[0].labelDate.getTime(), d('2026-03-29T23:59:00'), 'label date follows the row head');
assert.deepEqual(monthBuckets([]), [], 'empty set groups to nothing');

// 3. Component pins — WebKit + infinite-scroll contracts.
const view = readFileSync(new URL('../components/photo/photo-carousel-view.tsx', import.meta.url), 'utf8');
assert.match(view, /size-64 shrink-0/, 'thumbs must be fixed-size 16rem (256px, uiScale-friendly — sized for eyeballing differences)');
assert.match(
  view,
  /className="h-full w-full object-cover/,
  'img must fill the fixed-size button (resolvable height in WebKit flex)',
);
assert.match(view, /loading="lazy"/, 'thumbnails must lazy-load');
assert.match(view, /CHUNK_SIZE = \d+/, 'the ungrouped strip must render in chunks');
assert.match(view, /IntersectionObserver/, 'the strip must extend as the sentinel scrolls into view');
assert.match(view, /sentinelRef/, 'extension must be sentinel-driven, not eager');
const scrubHook = readFileSync(new URL('../lib/hooks/use-scrub-scroll.ts', import.meta.url), 'utf8');
assert.match(view, /resetKey=\{photos\}/, 'a new photo set must reset the strip scroll (via the row reset)');
assert.match(scrubHook, /ref\.current\.scrollLeft = 0/, 'the row reset must snap back to its head');
assert.match(view, /monthBuckets\(/, 'grouping must come from the checked pure module');
assert.match(view, /photoReviewStatus\(photo\.reviewDueAt/, 'review dots must keep the bento derivation');
assert.match(view, /Review overdue/, 'the review alert must have a text alternative, not colour alone');
// Scroll affordances — a desktop mouse without a tilt wheel has no other
// way into a horizontal strip: press-and-drag scrubbing plus a vertical
// wheel that scrubs the hovered overflowing row, and the click a scrub
// release synthesises must never reach a thumb. The logic lives in the
// shared hook; both the carousel rows and the chronology strip consume it.
assert.match(scrubHook, /passive: false/, 'the wheel scrub needs a manual non-passive listener (React synthetic wheel events cannot preventDefault)');
assert.match(scrubHook, /scrollWidth <= el\.clientWidth/, 'a non-overflowing row must leave the wheel to the page');
assert.match(scrubHook, /pointerType !== 'mouse'/, 'touch and pen keep the native scroller; only mice start a drag scrub');
assert.match(scrubHook, /onClickCapture/, 'the click synthesised by a scrub release must be swallowed before it reaches a thumb');
assert.match(scrubHook, /SCRUB_START_PX/, 'a release under the travel threshold must stay a plain click');
assert.match(view, /useScrubScroll/, 'carousel rows must keep the shared scrub affordances');
const strip = readFileSync(new URL('../components/photo/photo-chronology-strip.tsx', import.meta.url), 'utf8');
assert.match(strip, /useScrubScroll/, 'the chronology strip must share the scrub affordances');

// 4. DropZone contract — every dropzone (capture fallback, result files,
//    import dialog, logo) leans on these behaviours.
const dz = readFileSync(new URL('../components/ui/dropzone.tsx', import.meta.url), 'utf8');
assert.match(dz, /depthRef\.current \+= 1/, 'dragenter must count (child crossings re-fire it)');
assert.match(dz, /Math\.max\(0, depthRef\.current - 1\)/, 'dragleave must decrement without going negative');
assert.match(dz, /depthRef\.current = 0;[\s\S]{0,80}setIsActive\(false\)/, 'settle must reset the overlay unconditionally');
assert.match(dz, /handleDragOver[\s\S]{0,200}event\.preventDefault\(\)/, 'dragover must preventDefault or drop never fires');
assert.match(
  dz,
  /handleDragEnter[\s\S]{0,160}event\.stopPropagation\(\)/,
  'events must stop at the dropzone so PhotoUpload\'s window drop can\'t double-fire',
);
assert.match(dz, /handleDrop[\s\S]{0,200}event\.stopPropagation\(\)/, 'the handled drop must never reach the window listener');
assert.match(dz, /includes\('Files'\)/, 'only file drags count (text/URL drags must not flash the overlay)');
assert.match(dz, /onFilesRef\.current\(files\)/, 'the latest onFiles must run (listeners bind once)');
assert.match(dz, /if \(disabled\)/, 'disabled must tear down the listeners and clear the overlay');
// Stuck-overlay hardening + receiving phase (WKWebView materialises Finder
// file promises AFTER release and BEFORE the drop event — observed live):
// the overlay self-heals into a receiving state when dragover stops arriving,
// drop settles through the shared reset, and acceptance reads files not types.
assert.match(dz, /armClearTimer/, 'dragover must arm the self-heal timer');
assert.match(
  dz,
  /setTimeout[\s\S]{0,160}setIsReceiving\(true\)/,
  'the self-heal timer must transition to the receiving state, not clear outright',
);
assert.match(dz, /setTimeout[\s\S]{0,120}setIsReceiving\(false\)/, 'the receiving state must have its own safety timeout');
assert.match(dz, /handleDrop[\s\S]{0,120}settle\(\)/, 'drop must settle the overlay before any guard');
assert.match(dz, /settle\(\)[\s\S]{0,120}dataTransfer\?\.files/, 'acceptance must read dataTransfer.files, not types');
assert.match(dz, /\(isActive \|\| isReceiving\)/, 'the overlay must cover both the hover and receiving phases');
assert.match(dz, /Receiving files…/, 'the receiving phase must be named');

// 5. PhotoUpload's full-window overlay needs the same guarantees — it is the
//    surface that stuck on screen when WKWebView swallowed a drop.
const pu = readFileSync(new URL('../components/photo/photo-upload.tsx', import.meta.url), 'utf8');
assert.match(pu, /armClearTimer/, 'the window overlay must self-heal when dragover stops arriving');
assert.match(pu, /handleDrop[\s\S]{0,120}settle\(\)/, 'the window drop must settle the overlay before any guard');
assert.match(pu, /settle\(\)[\s\S]{0,120}dataTransfer\?\.files/, 'acceptance must read dataTransfer.files, not types');
// 6. Receiving phase, NOT a save-time progress modal: saves run one metadata
//    dialog at a time (the user rejected a progress bar around them) — the
//    overlay's job is to acknowledge the drop while WebKit receives the files.
assert.match(pu, /\(isDragActive \|\| isReceiving\)/, 'the overlay must cover both the hover and receiving phases');
assert.match(pu, /Receiving photos…/, 'the receiving phase must be named');
assert.match(pu, /setIsReceiving\(true\)/, 'the self-heal timer must transition to the receiving state');
assert.match(pu, /15000/, 'the receiving state must have its own safety timeout');
assert.doesNotMatch(
  pu,
  /isSaving && queue\.length > 1/,
  'no save-time progress modal — the one-at-a-time metadata dialog is the progress',
);

console.log('photo-carousel + dropzone self-check passed (grouping rules + component pins).');
