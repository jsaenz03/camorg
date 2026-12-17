/**
 * The photos bento/carousel choice (and the carousel's group-by-month) are
 * per-clinician preferences: they survive navigating away from the page and
 * app restarts, since they live in the clinicians.preferences JSON like
 * patientsView. The carousel replaces the bento's chronology strip with big
 * thumbnails and renders one row per month when grouping is on — newest
 * month on top.
 *
 * The fake IPC keeps the clinician row's preferences mutable so the UPDATE
 * from updatePreferences is really round-tripped, not assumed.
 */
import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __TAURI_INTERNALS__: Record<string, unknown>;
  }
}

test.use({ viewport: { width: 1200, height: 700 } });

async function fakeIpc(page: Page): Promise<void> {
  await page.addInitScript(() => {
    sessionStorage.setItem('camog.session', JSON.stringify({ clinicianId: 'c1', expiresAt: Date.now() + 3600000 }));
    const settings = { id: 'app', photos_dir: null, review_warning_days: 7, review_stale_days: 90, allow_public_signup: 1, logo: null, org_name: 'Clinic', session_timeout_ms: 1800000, idle_lock_timeout_ms: 300000 };
    // Preference writes survive page reloads (goto remounts the fake via
    // addInitScript) the way the real DB survives app restarts.
    const fakePrefsKey = 'camog.fake.preferences';
    const clinician = { id: 'c1', username: 'drx', display_name: 'Dr X', role: 'admin', is_active: 1, is_pending: 0, must_change_passcode: 0, preferences: sessionStorage.getItem(fakePrefsKey) ?? '{}', created_at: Date.now(), last_login_at: Date.now() };
    const patient = { id: 'p1', name: 'Test Patient', normalized_name: 'test patient', dob: null, photo_count: 3, deleted_photo_count: 0, created_at: Date.now(), updated_at: Date.now(), is_archived: 0, owner_clinician_id: null, is_org_shared: 0, consent_given_at: Date.now(), consent_scope: 'care', consent_expires_at: null, review_due_at: null, last_reviewed_at: null, email: null };
    // Two captures in March 2026, one in April 2026 — enough for a bento
    // chronology strip (≥2) and two month rows when grouping is on.
    const base = Date.parse('2026-03-10T09:00:00');
    const photoRow = (id: string, capturedAt: number) => ({
      id, patient_id: 'p1', original_file_name: `${id}.jpg`, image_path: `${id}.jpg`, thumbnail_path: `${id}.thumb.jpg`, mime_type: 'image/jpeg', file_size_bytes: 100, body_part: null, laterality: null, subpart: null, clinical_notes: null, pin_x: null, pin_y: null, pin_space: null, pin_view: null, review_due_at: null, last_reviewed_at: null, lesion_group: null, captured_at: capturedAt, created_at: capturedAt, updated_at: capturedAt, clinician_id: 'c1', is_deleted: 0, deleted_at: null,
    });
    const photos = [
      photoRow('ph1', base),
      photoRow('ph2', base + 86_400_000),
      photoRow('ph3', Date.parse('2026-04-02T10:00:00')),
    ];
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      plugins: {},
      transformCallback: () => Math.floor(Math.random() * 1e6),
      invoke: (cmd: string, args?: { query?: string; values?: unknown[] }): Promise<unknown> => {
        const q = (args?.query || '').toLowerCase();
        if (cmd === 'plugin:sql|select') {
          // The patient view's get-by-id must be matched before the generic
          // patients branch; the admin role short-circuits the access check,
          // so no patients-p access probe ever runs.
          if (q.includes('from patients where id')) return Promise.resolve([patient]);
          if (q.includes('from patients p')) return Promise.resolve([patient]);
          if (q.includes('count(')) return Promise.resolve([{ n: 1 }]);
          if (q.includes('from settings')) return Promise.resolve([settings]);
          if (q.includes('from clinicians')) return Promise.resolve([clinician]);
          if (q.includes('from photos')) return Promise.resolve(photos);
          if (q.includes('from result_files')) return Promise.resolve([]);
          if (q.includes('from audit_log')) return Promise.resolve([]);
          return Promise.resolve([]);
        }
        if (cmd === 'plugin:sql|execute') {
          // Persist preference writes into the fake row so a reload reads
          // back what was saved — the whole point under test.
          if (q.includes('update clinicians set preferences') && args?.values?.[0]) {
            clinician.preferences = args.values[0] as string;
            sessionStorage.setItem(fakePrefsKey, clinician.preferences);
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

test('photos carousel choice + month grouping survive navigating away', async ({ page }) => {
  await fakeIpc(page);
  await page.goto('/patients/view?id=p1');

  const bento = page.getByRole('tab', { name: 'Bento grid view' });
  const carousel = page.getByRole('tab', { name: 'Carousel view' });
  await bento.waitFor({ state: 'visible', timeout: 20000 });
  await expect(bento).toHaveAttribute('data-state', 'active'); // default
  // The view toggles live in their own right-aligned group — at this viewport
  // the filter row wraps, and the toggles must still sit at the bar's right
  // edge, away from the filter controls (measured, not class-asserted).
  const tabsBox = await carousel.boundingBox();
  const headingBox = await page.getByRole('heading', { name: /Timeline/ }).boundingBox();
  expect(tabsBox && headingBox && tabsBox.x > headingBox.x + 300).toBe(true);
  // Bento shows the chronology strip (its thumbs carry compare titles)…
  await expect(page.getByTitle(/compare with the previous photo/).first()).toBeVisible();

  await carousel.click();
  await expect(carousel).toHaveAttribute('data-state', 'active', { timeout: 5000 }); // saved + refreshed
  // …the carousel replaces it: no compare strip, big-thumbnail row instead.
  await expect(page.getByTitle(/compare with the previous photo/)).toHaveCount(0);
  await expect(page.locator('button[class*="size-64"]').first()).toBeVisible();

  // Group by month → one row per month, newest month on top.
  const group = page.getByRole('button', { name: 'Group photos by month' });
  await group.click();
  const april = page.getByRole('heading', { name: /April 2026/ });
  const march = page.getByRole('heading', { name: /March 2026/ });
  await expect(april).toBeVisible();
  await expect(march).toContainText('(2 photos)');
  const aprilBox = await april.boundingBox();
  const marchBox = await march.boundingBox();
  expect(aprilBox && marchBox && aprilBox.y < marchBox.y).toBe(true);

  // The choice survives a remount (stored in clinicians.preferences), and
  // grouping comes back pressed.
  await page.goto('/');
  await page.goto('/patients/view?id=p1');
  await carousel.waitFor({ state: 'visible', timeout: 20000 });
  await expect(carousel).toHaveAttribute('data-state', 'active');
  await expect(group).toHaveAttribute('data-state', 'on');
  await expect(april).toBeVisible();
});
