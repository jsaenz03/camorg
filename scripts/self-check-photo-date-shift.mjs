/**
 * Self-check for shiftCaptureDate (lib/utils/date-formatting.ts) — the
 * day-precision capture-date edit in the photo detail dialog.
 *
 * Run: node scripts/self-check-photo-date-shift.mjs
 *
 * Pins the contract the dialog relies on: re-dating a saved photo moves the
 * calendar day but keeps the original time of day (formatCaptureDate shows
 * "at h:mm a", so a midnight reset would be visible), malformed or cleared
 * input keeps the stored date untouched, and the strict parse never lets
 * new Date(string)'s UTC shift move the day across timezones.
 */

import assert from 'node:assert/strict';
import { shiftCaptureDate } from '../lib/utils/date-formatting.ts';

// 11 Dec 2026, 2:35:12.500 pm local — an afternoon capture being re-dated.
const afternoon = new Date(2026, 11, 11, 14, 35, 12, 500);

// The day moves; every clock component survives.
const shifted = shiftCaptureDate(afternoon, '2025-08-15');
assert.ok(shifted, 'a valid yyyy-MM-dd must shift');
assert.equal(shifted.getFullYear(), 2025, 'year must follow the input');
assert.equal(shifted.getMonth(), 7, 'month must follow the input (0-based Aug)');
assert.equal(shifted.getDate(), 15, 'day must follow the input');
assert.equal(shifted.getHours(), 14, 'hour of day must be kept');
assert.equal(shifted.getMinutes(), 35, 'minute must be kept');
assert.equal(shifted.getSeconds(), 12, 'second must be kept');
assert.equal(shifted.getMilliseconds(), 500, 'millisecond must be kept');

// Round-trip through exactly what <input type="date"> yields: no drift.
const ymd = `${afternoon.getFullYear()}-12-11`;
const roundTripped = shiftCaptureDate(afternoon, ymd);
assert.ok(roundTripped, 'the rendered input value must parse back');
assert.equal(roundTripped.getTime(), afternoon.getTime(), 'same-day round trip must be lossless');

// Not-a-date, cleared input, and day-first text all keep the stored date.
assert.equal(shiftCaptureDate(afternoon, ''), null, 'cleared input must not shift');
assert.equal(shiftCaptureDate(afternoon, '15/08/2025'), null, 'day-first text must not shift');
assert.equal(shiftCaptureDate(afternoon, '2025-08'), null, 'partial dates must not shift');
assert.equal(shiftCaptureDate(afternoon, 'not-a-date'), null, 'garbage must not shift');

// Impossible calendar dates roll over in the Date constructor — reject them.
assert.equal(shiftCaptureDate(afternoon, '2025-02-30'), null, '30 Feb must be rejected, not rolled to March');

console.log('photo-date-shift self-check passed');
