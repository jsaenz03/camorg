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
 *
 * The second and third tests cover the scroll affordances of both
 * filmstrips (vertical wheel and press-and-drag scrub an overflowing row —
 * the carousel's big rows and the bento view's chronology strip share one
 * hook; a scrub release must not synthesise a click) and the thumb click
 * opening the compare dialog — the strip's compare behaviour at thumbnail
 * size. The first test also covers the Sort control (flip + persistence)
 * and the bento's series stacks: the series dropdown is gone, a two-photo
 * series renders as one stacked tile, and clicking it filters the bento to
 * that series (banner + Show-all + Escape to leave; no modal).
 */
import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __TAURI_INTERNALS__: Record<string, unknown>;
  }
}

test.use({ viewport: { width: 1200, height: 700 } });

async function fakeIpc(page: Page, capturedDates?: number[]): Promise<void> {
  await page.addInitScript((capturedDates) => {
    sessionStorage.setItem('camog.session', JSON.stringify({ clinicianId: 'c1', expiresAt: Date.now() + 3600000 }));
    const settings = { id: 'app', photos_dir: null, review_warning_days: 7, review_stale_days: 90, allow_public_signup: 1, logo: null, org_name: 'Clinic', session_timeout_ms: 1800000, idle_lock_timeout_ms: 300000 };
    // Preference writes survive page reloads (goto remounts the fake via
    // addInitScript) the way the real DB survives app restarts.
    const fakePrefsKey = 'camog.fake.preferences';
    const clinician = { id: 'c1', username: 'drx', display_name: 'Dr X', role: 'admin', is_active: 1, is_pending: 0, must_change_passcode: 0, preferences: sessionStorage.getItem(fakePrefsKey) ?? '{}', created_at: Date.now(), last_login_at: Date.now() };
    const patient = { id: 'p1', name: 'Test Patient', normalized_name: 'test patient', dob: null, photo_count: 3, deleted_photo_count: 0, created_at: Date.now(), updated_at: Date.now(), is_archived: 0, owner_clinician_id: null, is_org_shared: 0, consent_given_at: Date.now(), consent_scope: 'care', consent_expires_at: null, review_due_at: null, last_reviewed_at: null, email: null };
    // Default: two captures in March 2026, one in April 2026 — enough for a
    // bento chronology strip (≥2) and two month rows when grouping is on.
    // A caller can pass its own capture times (e.g. a dozen March photos to
    // overflow the carousel row).
    const base = Date.parse('2026-03-10T09:00:00');
    const photoRow = (id: string, capturedAt: number, series: string | null = null) => ({
      id, patient_id: 'p1', original_file_name: `${id}.jpg`, image_path: `${id}.jpg`, thumbnail_path: `${id}.thumb.jpg`, mime_type: 'image/jpeg', file_size_bytes: 100, body_part: null, laterality: null, subpart: null, clinical_notes: null, pin_x: null, pin_y: null, pin_space: null, pin_view: null, review_due_at: null, last_reviewed_at: null, lesion_group: series, captured_at: capturedAt, created_at: capturedAt, updated_at: capturedAt, clinician_id: 'c1', is_deleted: 0, deleted_at: null,
    });
    // ph1+ph2 share the "Mole" series — enough for a bento stack; ph3 unlinked.
    const photos = (capturedDates ?? [base, base + 86_400_000, Date.parse('2026-04-02T10:00:00')]).map(
      (capturedAt, i) => photoRow(`ph${i + 1}`, capturedAt, i < 2 ? 'Mole' : null),
    );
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
  }, capturedDates ?? null);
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

  // …and series organise visually: the series select is GONE (no dropdown —
  // stacks replaced it), ph1+ph2 render as one "Mole" stack anchored by the
  // newest member, and clicking the stack FILTERS the bento to that series
  // — the old dropdown's job, no modal involved.
  await expect(page.getByText('All lesion series')).toHaveCount(0);
  const stackChip = page.getByTitle(/Shows only the series “Mole”/);
  await expect(stackChip).toBeVisible();
  await expect(stackChip).toContainText('2');
  const stackTile = page.getByRole('button', { name: /shows only the “Mole” series/ });
  await stackTile.click();
  await expect(page.getByText('Filtered to series “Mole”', { exact: false })).toBeVisible();
  await expect(page.locator('[role="dialog"]')).toHaveCount(0); // no modal
  // The focused gallery shows the series' photos as plain tiles — the stack
  // chip is gone (nothing to stack while focused).
  await expect(stackChip).toHaveCount(0);
  const seriesTiles = page.getByRole('button', { name: /^Photo of Unspecified, captured/ });
  await expect(seriesTiles).toHaveCount(2);

  // The banner's Show-all leaves the focus (the stack returns).
  await page.getByRole('button', { name: 'Show all photos' }).click();
  await expect(page.getByText('Filtered to series “Mole”', { exact: false })).toHaveCount(0);
  await expect(stackChip).toBeVisible();

  // Escape is the other way out of a live series focus.
  await stackTile.click();
  await expect(page.getByText('Filtered to series “Mole”', { exact: false })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Filtered to series “Mole”', { exact: false })).toHaveCount(0);

  await carousel.click();
  await expect(carousel).toHaveAttribute('data-state', 'active', { timeout: 5000 }); // saved + refreshed
  // …the carousel replaces it: no size-16 strip; the big thumbnails carry
  // the compare click themselves now (same phrasing as the strip's titles).
  await expect(page.locator('button[class*="size-16"]')).toHaveCount(0);
  await expect(page.getByTitle(/compare with the previous photo/)).toHaveCount(3);
  await expect(page.locator('button[class*="size-64"]').first()).toBeVisible();

  // The Sort control flips the row's reading direction (newest-first
  // default), and the choice persists like the view toggle does.
  const firstThumb = page.locator('[data-scrub-row] button').first();
  await expect(firstThumb).toHaveAccessibleName(/Apr 2, 2026/); // newest capture
  const sortSelect = page.getByRole('combobox', { name: 'Sort photos' });
  await sortSelect.click();
  await page.getByRole('option', { name: 'Oldest captures first' }).click();
  await expect(firstThumb).toHaveAccessibleName(/Mar 10, 2026/); // oldest capture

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

  // The choices survive a remount (stored in clinicians.preferences), and
  // grouping comes back pressed.
  await page.goto('/');
  await page.goto('/patients/view?id=p1');
  await carousel.waitFor({ state: 'visible', timeout: 20000 });
  await expect(carousel).toHaveAttribute('data-state', 'active');
  await expect(group).toHaveAttribute('data-state', 'on');
  await expect(april).toBeVisible();
  await expect(sortSelect).toContainText('Oldest captures first');
});

test('carousel rows scrub by wheel and drag; a plain click opens compare', async ({ page }) => {
  // A dozen captures → one ~3.2kpx-wide March row that overflows the
  // 1200px window, so the scroll affordances have something to scrub.
  await fakeIpc(page, Array.from({ length: 12 }, (_, i) => Date.parse('2026-03-10T09:00:00') + i * 86_400_000));
  await page.goto('/patients/view?id=p1');
  await page.getByRole('tab', { name: 'Carousel view' }).click();
  const row = page.locator('[data-scrub-row]').first();
  await expect(row).toBeVisible();
  const thumbs = page.locator('button[class*="size-64"]');
  await expect(thumbs).toHaveCount(12);

  // The vertical wheel, hovering the row, scrubs the row — not the page.
  await thumbs.nth(1).hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // Press-and-drag scrubs too — and the release on a thumb stays a scrub:
  // it must not synthesise the compare click.
  await thumbs.nth(1).hover();
  const before = await row.evaluate((el) => el.scrollLeft);
  const box = (await thumbs.nth(1).boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(box.x - 320, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const after = await row.evaluate((el) => el.scrollLeft);
  expect(after).toBeGreaterThan(before + 240); // ~320px of scrub minus clamping
  await expect(page.getByRole('heading', { name: 'Compare photos' })).toHaveCount(0);

  // A click without travel is still a compare click — the photo beside its
  // predecessor (the chronology strip's behaviour at thumbnail size).
  await thumbs.nth(2).click();
  await expect(page.getByRole('heading', { name: 'Compare photos' })).toBeVisible();
});

test('the chronology strip scrubs by wheel and drag in bento view', async ({ page }) => {
  // 24 captures → a strip (~1.8kpx) that overflows the window, so the same
  // affordances the carousel rows got have something to scrub here too.
  await fakeIpc(page, Array.from({ length: 24 }, (_, i) => Date.parse('2026-03-10T09:00:00') + i * 86_400_000));
  await page.goto('/patients/view?id=p1');

  // Bento is the default view and the strip renders for ≥2 photos.
  const strip = page.locator('[data-scrub-row]').first();
  await expect(strip).toBeVisible();
  const thumbs = page.getByTitle(/compare with the previous photo/);
  await expect(thumbs).toHaveCount(24);

  // The vertical wheel, hovering the strip, scrubs the strip — not the page.
  await thumbs.nth(1).hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  // Press-and-drag scrubs too — and the release on a thumb stays a scrub:
  // it must not synthesise the compare click.
  await thumbs.nth(1).hover();
  const before = await strip.evaluate((el) => el.scrollLeft);
  const box = (await thumbs.nth(1).boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(box.x - 200, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  const after = await strip.evaluate((el) => el.scrollLeft);
  expect(after).toBeGreaterThan(before + 150); // ~200px of scrub minus clamping
  await expect(page.getByRole('heading', { name: 'Compare photos' })).toHaveCount(0);

  // A plain strip click is still a compare click.
  await thumbs.nth(5).click();
  await expect(page.getByRole('heading', { name: 'Compare photos' })).toBeVisible();
});
