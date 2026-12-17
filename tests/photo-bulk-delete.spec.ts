/**
 * Multi-select bulk photo deletion, measured end-to-end against the fake IPC:
 *  - Shift-click extends the selection from the anchor: ⌘-click the first
 *    tile, Shift-click the last, and the middle tile lands in the bar's
 *    "3 selected" too;
 *  - the action bar sticks to the viewport bottom — a selection made in the
 *    top rows must show its Delete without scrolling (measured at a 400px
 *    viewport, where the bar's flow position sits below the fold);
 *  - the confirm dialog deletes through the real service path (the fake
 *    flips the rows' is_deleted on the same UPDATE the Rust DB runs), the
 *    grid refreshes empty, and the bar clears away.
 */
import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __TAURI_INTERNALS__: Record<string, unknown>;
  }
}

test.use({ viewport: { width: 900, height: 400 } });

async function fakeIpc(page: Page): Promise<void> {
  await page.addInitScript(() => {
    sessionStorage.setItem('camog.session', JSON.stringify({ clinicianId: 'c1', expiresAt: Date.now() + 3600000 }));
    const settings = { id: 'app', photos_dir: null, review_warning_days: 7, review_stale_days: 90, allow_public_signup: 1, logo: null, org_name: 'Clinic', session_timeout_ms: 1800000, idle_lock_timeout_ms: 300000, trial_started_at: Date.now(), install_id: 'inst-1', licence_key: null, licence_token: null, licence_auto_renew: 0 };
    const clinician = { id: 'c1', username: 'drx', display_name: 'Dr X', role: 'admin', is_active: 1, is_pending: 0, must_change_passcode: 0, preferences: '{}', created_at: Date.now(), last_login_at: Date.now() };
    const patient = { id: 'p1', name: 'Test Patient', normalized_name: 'test patient', dob: null, photo_count: 3, deleted_photo_count: 0, created_at: Date.now(), updated_at: Date.now(), is_archived: 0, owner_clinician_id: null, is_org_shared: 0, consent_given_at: Date.now(), consent_scope: 'care', consent_expires_at: null, review_due_at: null, last_reviewed_at: null, email: null };
    const base = Date.parse('2026-03-10T09:00:00');
    const photoRow = (id: string, capturedAt: number) => ({
      id, patient_id: 'p1', original_file_name: `${id}.jpg`, image_path: `${id}.jpg`, thumbnail_path: `${id}.thumb.jpg`, mime_type: 'image/jpeg', file_size_bytes: 100, body_part: null, laterality: null, subpart: null, clinical_notes: null, pin_x: null, pin_y: null, pin_space: null, pin_view: null, review_due_at: null, last_reviewed_at: null, lesion_group: null, captured_at: capturedAt, created_at: capturedAt, updated_at: capturedAt, clinician_id: 'c1', is_deleted: 0, deleted_at: null as number | null,
    });
    const photos = [
      photoRow('ph1', base),
      photoRow('ph2', base + 86_400_000),
      photoRow('ph3', base + 172_800_000),
    ];
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      plugins: {},
      transformCallback: () => Math.floor(Math.random() * 1e6),
      invoke: (cmd: string, args?: { query?: string; values?: unknown[] }): Promise<unknown> => {
        const q = (args?.query || '').toLowerCase();
        if (cmd === 'plugin:sql|select') {
          if (q.includes('from patients where id')) return Promise.resolve([patient]);
          if (q.includes('from patients p')) return Promise.resolve([patient]);
          if (q.includes('count(')) return Promise.resolve([{ n: 1 }]);
          if (q.includes('from settings')) return Promise.resolve([settings]);
          if (q.includes('from clinicians')) return Promise.resolve([clinician]);
          if (q.includes('from photos where id = $1')) {
            const row = photos.find((p) => p.id === args?.values?.[0]);
            return Promise.resolve(row ? [row] : []);
          }
          if (q.includes('from photos')) {
            // The real list query filters soft-deleted rows in SQL unless the
            // show-deleted preference is on — emulate that WHERE clause.
            return Promise.resolve(
              q.includes('is_deleted = 0') ? photos.filter((p) => p.is_deleted === 0) : [...photos],
            );
          }
          if (q.includes('from result_files')) return Promise.resolve([]);
          if (q.includes('from audit_log')) return Promise.resolve([]);
          return Promise.resolve([]);
        }
        if (cmd === 'plugin:sql|execute') {
          // The bulk delete runs the same soft-delete UPDATE the Rust DB
          // runs — flip the fake rows so the refresh really loses them.
          if (q.includes('update photos set is_deleted') && args?.values) {
            const id = args.values[2] as string;
            const row = photos.find((p) => p.id === id);
            if (row) {
              row.is_deleted = 1;
              row.deleted_at = Date.now();
            }
          }
          return Promise.resolve([1, 0]);
        }
        if (cmd === 'remote_camera_active') return Promise.resolve(null);
        if (cmd === 'get_phone_link_remember') return Promise.resolve(false);
        if (cmd?.startsWith('plugin:event|')) return Promise.resolve(Math.floor(Math.random() * 1e6));
        if (cmd?.startsWith('plugin:path|')) return Promise.resolve('/tmp');
        if (cmd?.startsWith('plugin:fs|')) return Promise.resolve(cmd.includes('exists') ? true : null);
        if (cmd?.startsWith('plugin:dialog|')) return Promise.resolve(null);
        return Promise.resolve(null);
      },
    };
  });
}

test('shift-range selection, sticky delete bar, bulk delete', async ({ page }) => {
  await fakeIpc(page);
  await page.goto('/patients/view?id=p1');

  const tile = (id: string) => page.locator(`button[data-photo-id="${id}"]`);
  await tile('ph1').waitFor({ state: 'visible', timeout: 20000 });

  // ⌘/Ctrl-click the first tile, Shift-click the last: the range covers all
  // three (the middle tile is selected without ever being clicked).
  await tile('ph1').click({ modifiers: ['ControlOrMeta'] });
  await expect(tile('ph1')).toHaveClass(/ring-2 ring-primary/);
  await tile('ph3').click({ modifiers: ['Shift'] });
  for (const id of ['ph1', 'ph2', 'ph3']) {
    await expect(tile(id)).toHaveClass(/ring-2 ring-primary/);
  }

  const bar = page.getByText('3 selected', { exact: false });
  await expect(bar).toBeVisible();

  // Fixed bar: unscrolled at a 400px viewport the bar's flow position (after
  // header + strip + filter bar + grid) sits below the fold — yet the bar
  // must be fully on screen, pinned to the viewport bottom, and centred on
  // the window (clear of the fixed sidebar).
  await page.evaluate(() => window.scrollTo(0, 0));
  const barDiv = page.locator('div.fixed.bottom-4');
  await expect(barDiv).toBeVisible();
  const barDivBox = await barDiv.boundingBox();
  expect(barDivBox).not.toBeNull();
  expect(barDivBox!.y + barDivBox!.height).toBeLessThanOrEqual(400);
  // Centred on the window (inset-x-0 + mx-auto + w-fit), clear of the fixed
  // sidebar: the bar div's own centre must sit within a few px of the middle.
  expect(Math.abs(barDivBox!.x + barDivBox!.width / 2 - 450)).toBeLessThan(8);
  const deleteBtn = page.getByRole('button', { name: 'Delete', exact: true });
  await expect(deleteBtn).toBeVisible();

  // Confirm dialog → the real per-photo service path runs → the grid
  // refreshes empty and the bar clears away.
  await deleteBtn.click();
  await expect(page.getByRole('heading', { name: 'Delete 3 photos?' })).toBeVisible();
  await page.getByRole('button', { name: 'Delete 3 photos' }).click();
  await expect(page.getByText('Deleted 3 photos')).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('3 selected')).toHaveCount(0);
  await expect(page.getByText('No photos yet')).toBeVisible();
});
