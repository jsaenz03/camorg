#!/usr/bin/env node
/**
 * Self-check for the photo organising layer (24 Dec 2026 round):
 *  - lib/photo/photo-sort.ts — the toolbar Sort control's five orders, run
 *    as the REAL module under Node's type stripping (dependency-free on
 *    purpose, like carousel-groups);
 *  - lib/photo/photo-stacks.ts — the bento's series-stack grouping, plus
 *    the wiring pins: the bento must render units through it and hand stack
 *    clicks to the host (click-to-filter — no reveal modal exists).
 *
 * Run: node scripts/self-check-photo-organise.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_PHOTO_SORT, PHOTO_SORT_OPTIONS, isPhotoSort, sortPhotos } from '../lib/photo/photo-sort.ts';
import { groupIntoUnits } from '../lib/photo/photo-stacks.ts';

/** Minimal stand-in — sorting only touches capturedAt/createdAt/bodyPart/
    lesionGroup (+ ids for assertions). */
function photo(id, { capturedAt, addedAt = capturedAt, bodyPart = null, series = null }) {
  return {
    id,
    capturedAt: new Date(capturedAt),
    createdAt: new Date(addedAt),
    bodyPart,
    lesionGroup: series,
  };
}
const d = (s) => Date.parse(s);
const ids = (photos) => photos.map((p) => p.id);

// ---- sortPhotos: the five toolbar orders ----

// One capture per day, added out of order (import back-fill), spread over
// two body parts and two series.
const a = photo('a', { capturedAt: d('2026-03-10T09:00:00'), addedAt: d('2026-03-11T08:00:00'), bodyPart: 'face', series: 'Mole' });
const b = photo('b', { capturedAt: d('2026-03-12T09:00:00'), addedAt: d('2026-03-10T08:00:00'), bodyPart: 'hand', series: 'Rash' });
const c = photo('c', { capturedAt: d('2026-03-11T09:00:00'), addedAt: d('2026-03-12T08:00:00'), bodyPart: 'face', series: null });
const input = [a, b, c];

// capture-newest (the default): b (12th) → c (11th) → a (10th).
assert.equal(DEFAULT_PHOTO_SORT, 'capture-newest', 'default order is newest captures first');
assert.deepEqual(ids(sortPhotos(input, 'capture-newest')), ['b', 'c', 'a']);

// capture-oldest: the exact reverse.
assert.deepEqual(ids(sortPhotos(input, 'capture-oldest')), ['a', 'c', 'b']);

// added-newest: import order decides — b was added first, so it sorts last.
assert.deepEqual(
  ids(sortPhotos(input, 'added-newest')),
  ['c', 'a', 'b'],
  'date added, not capture date (capture dates are editable)',
);

// body-part: A–Z on the enum key with unlabelled trailing; within a part,
// oldest → newest.
assert.deepEqual(
  ids(sortPhotos(input, 'body-part')),
  ['a', 'c', 'b'],
  'face photos together oldest first; hand after',
);
const unlabelled = photo('u', { capturedAt: d('2026-03-13T09:00:00') });
assert.deepEqual(ids(sortPhotos([...input, unlabelled], 'body-part')).at(-1), 'u', 'unlabelled part trails');

// series: A–Z, series photos contiguous, each series oldest → newest, and
// unfiled photos (no series) trailing in capture order.
const moleBefore = photo('mb', { capturedAt: d('2026-03-09T09:00:00'), bodyPart: 'face', series: 'Mole' });
assert.deepEqual(
  ids(sortPhotos([c, a, moleBefore, b], 'series')),
  [moleBefore.id, a.id, b.id, c.id],
  'Mole series contiguous oldest first, then Rash, unfiled last',
);

// Ties never shuffle: equal keys keep the input order (stable sort).
assert.deepEqual(ids(sortPhotos([a, a], 'capture-newest')), [a.id, a.id]);

// ---- the option list drives both the menu and the pref whitelist ----

assert.deepEqual(
  PHOTO_SORT_OPTIONS.map((o) => o.value),
  ['capture-newest', 'capture-oldest', 'added-newest', 'body-part', 'series'],
  'menu order is the persisted-value whitelist',
);
for (const option of PHOTO_SORT_OPTIONS) {
  assert.ok(isPhotoSort(option.value), 'every option passes its own whitelist');
}
assert.equal(isPhotoSort('randomness'), false, 'junk values are rejected, not defaulted silently');

// ---- groupIntoUnits: the bento's series stacks ----

// ≥2 photos sharing a series collapse into ONE unit anchored by the member
// that sorts first; the rest are absorbed (no tiles of their own).
const s1 = photo('s1', { capturedAt: d('2026-03-10T09:00:00'), series: 'Mole' });
const s2 = photo('s2', { capturedAt: d('2026-03-12T09:00:00'), series: 'Mole' });
const lone = photo('lone', { capturedAt: d('2026-03-11T09:00:00') });
const units = groupIntoUnits([s2, lone, s1]); // display order: newest first
assert.equal(units.length, 2, 'a 2-photo series collapses into one stack unit');
assert.deepEqual(
  units.map((u) => u.photo.id),
  ['s2', 'lone'],
  'the stack anchors at the newest member and units keep display order',
);
assert.equal(units[0].stack?.series, 'Mole');
assert.deepEqual(
  units[0].stack?.photos.map((p) => p.id),
  ['s2', 's1'],
  'the stack carries its members in display order (the count chip reads it)',
);
assert.equal(units[0].stack?.anchor.id, 's2');
assert.equal(units[1].stack, null, 'unlinked photos stay plain tiles');

// A series reduced to ONE photo in view (filters) does NOT stack.
const units1 = groupIntoUnits([s2]);
assert.equal(units1.length, 1);
assert.equal(units1[0].stack, null, 'a lone series member renders as a plain tile');

// While a series is in focus (click-to-filter), its photos render as plain
// tiles — no meta-stack of the whole series, or the focused gallery would
// collapse to a single tile and there would be no way back but the banner.
const focused = groupIntoUnits([s2, s1], { focusSeries: 'Mole' });
assert.equal(focused.length, 2, 'focused series photos stay individual tiles');
assert.ok(focused.every((u) => u.stack === null), 'focus means no stacking');

// ---- wiring pins: the bento renders stacks, the reveal is reachable ----

const bento = readFileSync(new URL('../components/photo/photo-bento.tsx', import.meta.url), 'utf8');
assert.match(bento, /groupIntoUnits\(photos, \{ focusSeries: seriesFocus \}\)/, 'the bento must collapse photos into units through the checked module');
assert.match(bento, /onStackClick\?\.\(stack\.series\)/, 'a stack click must hand the series to the host (click-to-filter, no modal)');
assert.match(bento, /stackCount=\{stack \? stack\.photos\.length : undefined\}/, 'the anchor tile must carry the count chip');
assert.doesNotMatch(bento, /PhotoStackDialog/, 'no reveal modal — clicking a stack filters the gallery');
assert.match(bento, /isolate/, 'the stack wrapper must isolate its stacking context (negative-z sheets otherwise sink under the page background)');
const card = readFileSync(new URL('../components/photo/photo-card.tsx', import.meta.url), 'utf8');
assert.match(card, /stackCount != null/, 'the anchor tile must say what activation does');
assert.match(card, /Click to filter/, 'the stack chip must say it filters');
const timeline = readFileSync(new URL('../components/photo/photo-timeline.tsx', import.meta.url), 'utf8');
assert.match(timeline, /onStackClick=\{setSeriesFocus\}/, 'the timeline must route stack clicks into its series focus');
assert.match(timeline, /Filtered to series/, 'the focus banner must be visible while a stack filter is live');

console.log('photo-organise self-check passed (sort orders + bento stack-to-filter)');
