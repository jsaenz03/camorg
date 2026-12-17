#!/usr/bin/env node
/**
 * Bulk photo deletion pins (multi-select → PhotoBulkActions).
 *
 * The galleries' ⌘/Ctrl multi-selection gains a bulk soft-delete: a bar with
 * the count + Delete + Clear, one confirm dialog, then photoService.deletePhoto
 * per selected photo. This pin fails if the wiring drifts:
 *  - already-deleted photos in the selection are skipped, not re-deleted;
 *  - each delete runs the real per-photo service path (access check, audit,
 *    patient recount) — never a bespoke SQL bulk update;
 *  - a partial failure keeps the selection for a retry; a clean run clears it
 *    and refreshes the parent;
 *  - both galleries (patient timeline, global Photos browser) mount the bar;
 *  - the confirm dialog participates in the Ctrl/Cmd+Enter shortcut.
 *
 * Run: node scripts/self-check-photo-bulk-delete.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const comp = readFileSync(new URL('../components/photo/photo-bulk-actions.tsx', import.meta.url), 'utf8');

// 1. The component's contract.
assert.match(comp, /filter\(\(p\) => !p\.isDeleted\)/, 'must skip already-deleted photos instead of re-stamping deletedAt');
assert.match(comp, /photoService\.deletePhoto\(photo\.id\)/, 'must delete through the per-photo service path (access check + audit + recount)');
assert.match(comp, /firstError \?\?= err instanceof Error \? err\.message/, 'must collect the first failure and keep deleting the rest');
assert.match(comp, /if \(firstError\)/, 'must surface failures separately from successes');
assert.match(comp, /onDeleted\(\)/, 'must refresh the parent after a successful delete');
assert.match(comp, /onClear\(\);\n/, 'must clear the selection after a clean run (no failures)');
assert.match(comp, /data-confirm-shortcut/, 'confirm dialog must join the Ctrl/Cmd+Enter shortcut');
assert.match(comp, /if \(selection\.length === 0\) return null/, 'must render nothing without a live selection');
assert.match(comp, /fixed bottom-4 inset-x-0/, 'bar must pin to the viewport bottom — a selection made in the top rows must not hide its own Delete below the fold (sticky cannot: its parent box can start below the fold)');

// 2. Shift-click range select: card reports the gesture, the bento hands it
//    to the owner, both owners extend from the anchor and clear it on Escape.
const card = readFileSync(new URL('../components/photo/photo-card.tsx', import.meta.url), 'utf8');
assert.match(card, /onRangeSelect && e\.shiftKey/, 'shift-click must extend the selection instead of opening the detail dialog');
const bento = readFileSync(new URL('../components/photo/photo-bento.tsx', import.meta.url), 'utf8');
assert.match(bento, /onRangeSelect=\{onRangeSelect \? \(\) => onRangeSelect\(photo\) : undefined\}/, 'bento must hand each tile\'s shift-click to the owner');

// 3. Both galleries mount the bar against their live selection, and wire the
//    same shift-range + refresh plumbing.
const timeline = readFileSync(new URL('../components/photo/photo-timeline.tsx', import.meta.url), 'utf8');
assert.match(timeline, /selection\.length > 0 && \(\n\s+<PhotoBulkActions/, 'patient timeline must show the bar while a selection is live');
assert.match(timeline, /onPhotosChanged\?\.\(\)/, 'patient timeline must report the change upward');

const photosPage = readFileSync(new URL('../app/(dashboard)/photos/page.tsx', import.meta.url), 'utf8');
assert.match(photosPage, /<PhotoBulkActions/, 'global Photos browser must mount the bar');
assert.match(photosPage, /onDeleted=\{\(\) => void refresh\(\)\}/, 'global Photos browser must refresh its query after a delete');

for (const [name, src] of [['timeline', timeline], ['photos page', photosPage]]) {
  assert.match(src, /onRangeSelect=\{handleRangeSelect\}/, `${name} must extend the selection on shift-click`);
  assert.match(src, /rangeSelectIds\(/, `${name} must compute ranges through the pinned helper`);
  assert.match(src, /anchorIdRef\.current = null/, `${name} must drop the range anchor when the selection clears (Escape)`);
}

const patientPage = readFileSync(new URL('../app/(dashboard)/patients/view/page.tsx', import.meta.url), 'utf8');
assert.match(patientPage, /onPhotosChanged=\{handleDialogChanged\}/, 'patient page must reuse the dialog refresh (photos + patient card counts)');

console.log('photo-bulk-delete: skip-deleted, per-photo service path, partial-failure, floating bar and shift-range wiring pinned');
