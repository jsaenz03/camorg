#!/usr/bin/env node
/**
 * Self-check for the report-generation progress dialog — pins the IPC
 * wiring between the report page and the Rust renderer, plus the page's
 * preview-loop progress (the report page's own load phase decrypts and
 * downscales every photo sequentially and was the "app hung" wait before
 * the dialog covered it). This is exactly the boundary that drifts
 * silently: tauri ignores unknown JS invoke args and the Rust side takes
 * the channel as Option (the phone-initiated report sends none), so a
 * dropped or renamed onProgress on either side degrades to a hidden
 * no-progress render with no build error.
 *
 * Run: node scripts/self-check-report-progress.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const rust = readFileSync(
  new URL('../src-tauri/src/report.rs', import.meta.url),
  'utf8',
);
const page = readFileSync(
  new URL('../app/(dashboard)/patients/report/page.tsx', import.meta.url),
  'utf8',
);
const companion = readFileSync(
  new URL('../lib/services/companion-service.ts', import.meta.url),
  'utf8',
);

const count = (re, text) => (text.match(re) ?? []).length;

// 1. Both report commands accept an optional progress channel.
assert.equal(
  count(/on_progress: Option<tauri::ipc::JavaScriptChannelId>/g, rust),
  2,
  'generate_case_report and email_case_report must each take the optional channel',
);
// Resolved onto the main webview (channel ids only work on their creator).
assert.equal(
  count(/id\.channel_on\(wv\.as_ref\(\)\.clone\(\)\)/g, rust),
  2,
  'both commands must resolve the channel on the main webview',
);

// 2. The renderer emits the three stages: one ping per prepared photo,
//    one when layout starts, one as the mail client opens.
assert.equal(
  count(/stage: String::from\("photos"\)/g, rust),
  1,
  'per-photo progress pings during the read/decrypt loop',
);
assert.equal(
  count(/stage: String::from\("render"\)/g, rust),
  1,
  'a render-stage ping before krilla lays out the pages',
);
assert.equal(
  count(/stage: String::from\("handoff"\)/g, rust),
  1,
  'a handoff ping so the UI hides the dialog while the mail client is open',
);

// 3. The page feeds both invokes through a progress channel.
assert.ok(page.includes('new Channel<ReportProgress>()'), 'page creates a Channel');
assert.equal(
  count(/onProgress: makeProgressChannel\(alive\)/g, page),
  2,
  'both generate_case_report and email_case_report must pass the channel',
);
// A ping landing after its invoke settled must not re-open the
// non-dismissable dialog — each channel is guarded by its own alive flag.
assert.equal(
  count(/alive\.current = false/g, page),
  2,
  'both handlers must retire their channel in finally',
);
// "handoff" clears the dialog — the email handoff blocks the invoke until
// the mail client is closed, so the dialog must not sit there claiming to
// render.
assert.ok(
  page.includes("p.stage === 'handoff' ? null : p"),
  'handoff ping clears the progress state',
);

// 4. The busy dialog is non-dismissable and shows both phases.
assert.ok(page.includes('open={progress !== null}'), 'dialog bound to progress state');
assert.ok(
  page.includes('showCloseButton={false}'),
  'busy dialog hides the close button — there is nothing to cancel',
);
assert.ok(page.includes("progress?.stage === 'photos'"), 'determinate photo phase');
assert.ok(page.includes('Preparing photos'), 'photo-count copy');
assert.ok(page.includes('Laying out the pages…'), 'render-phase copy');

// 5. Every wait reports progress: the preview loop (init + per photo) and
//    both render invokes start a determinate "photos" phase...
assert.equal(
  count(/setProgress\(\{ done:/g, page),
  4,
  'preview-loop init, per-photo update, Save PDF init and email init each report progress',
);
// ...and every path clears it when done (load finally + two render
// finallys) — a stuck dialog would block the whole page.
assert.equal(
  count(/setProgress\(null\)/g, page),
  3,
  'load, Save PDF and email paths must each clear progress',
);

// 6. The dialog renders while the preview loop runs (skeleton branch) as
//    well as on the loaded page.
assert.equal(
  count(/\{busyDialog\}/g, page),
  2,
  'busy dialog shown during the loading skeleton and the loaded page',
);
// Stale effect runs (filter change, StrictMode remount) must not re-open
// the dialog after the fresh run cleared it, and a photo-less patient must
// not flash "0 of 0".
assert.ok(
  page.includes('if (!cancelled) {\n            setProgress'),
  'per-photo progress respects the effect cancelled flag',
);
assert.ok(
  page.includes('ordered.length > 0'),
  'no progress ping for a photo-less patient',
);

// 7. The phone-initiated report stays headless: no channel passed.
const companionCall = companion.slice(
  companion.indexOf("'generate_case_report'"),
  companion.indexOf("'stage_remote_report'"),
);
assert.ok(
  !companionCall.includes('onProgress'),
  'the phone flow calls without a channel — the Rust side must tolerate None',
);

console.log('self-check-report-progress: all assertions passed');
