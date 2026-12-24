/**
 * Tight-window layout checks (browser-only smoke test).
 *
 * The Tauri window floor is 900×600 (tauri.conf.json). At that size the
 * settings tab strip's min-content used to push the whole SidebarInset 97px
 * out of the window — silently clipped by html's overflow-x: clip — and the
 * dashboard header squeezed the greeting beside the action buttons. Pins:
 * every route renders fully at the floor, the settings tabs wrap instead of
 * overflowing, the header actions drop below the title, and content that
 * genuinely cannot adapt scrolls sideways inside main (never clipped, never
 * out the window). The html-level overflow-x: clip and the all-hidden
 * scrollbars (scrollbar-stability) are untouched by all of this.
 */
import { expect, test, type Page } from '@playwright/test';

// Seven dashboard routes compile one after another against the dev server —
// well past the 30s default on a loaded machine.
test.setTimeout(120_000);

declare global {
  interface Window {
    __TAURI_INTERNALS__: Record<string, unknown>;
  }
}

/** Fake Tauri IPC: admin clinician, minimal settings row, empty data. */
async function fakeDesktop(page: Page, prefs = '{}'): Promise<void> {
  await page.addInitScript((prefs) => {
    sessionStorage.setItem('camog.session', JSON.stringify({ clinicianId: 'c1', expiresAt: Date.now() + 3600000 }));
    const settings = { id: 'app', photos_dir: null, review_warning_days: 7, review_stale_days: 90, allow_public_signup: 1, logo: null, org_name: 'Clinic', session_timeout_ms: 1800000, idle_lock_timeout_ms: 300000 };
    const clinician = { id: 'c1', username: 'drx', display_name: 'Dr X', role: 'admin', is_active: 1, is_pending: 0, must_change_passcode: 0, preferences: prefs, created_at: Date.now(), last_login_at: Date.now() };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      plugins: {},
      transformCallback: () => Math.floor(Math.random() * 1e6),
      invoke: (cmd: string, args?: { query?: string; values?: unknown[] }): Promise<unknown> => {
        const q = (args?.query || '').toLowerCase();
        if (cmd === 'plugin:sql|select') {
          if (q.includes('count(')) return Promise.resolve([{ n: 3 }]);
          if (q.includes('from settings')) return Promise.resolve([settings]);
          if (q.includes('from clinicians')) return Promise.resolve([{ ...clinician, preferences: prefs }]);
          return Promise.resolve([]);
        }
        if (cmd === 'plugin:sql|execute') return Promise.resolve([1, 0]);
        if (cmd === 'remote_camera_active') return Promise.resolve(null);
        if (cmd === 'get_phone_link_remember') return Promise.resolve(false);
        if (cmd?.startsWith('plugin:event|')) return Promise.resolve(Math.floor(Math.random() * 1e6));
        if (cmd?.startsWith('plugin:path|')) return Promise.resolve('/tmp');
        if (cmd?.startsWith('plugin:fs|')) return Promise.resolve(cmd.includes('exists') ? true : null);
        if (cmd?.startsWith('plugin:dialog|')) return Promise.resolve(null);
        return Promise.resolve(null);
      },
    };
  }, prefs);
}

/** Deepest elements extending past the viewport's right edge. */
function overflowingLeafRights(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: number[] = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > vw + 1) out.push(Math.round(r.right));
    }
    return out;
  });
}

test.use({ viewport: { width: 900, height: 600 } });

test('every dashboard route renders fully at the 900×600 floor', async ({ page }) => {
  await fakeDesktop(page);
  const routes = [
    '/', '/patients', '/patients/view?id=p1', '/patients/report', '/photos', '/compare',
    '/settings?tab=profile', '/settings?tab=templates', '/settings?tab=users',
    '/settings?tab=access', '/settings?tab=invitations', '/settings?tab=storage',
    '/settings?tab=audit', '/settings?tab=licence', '/settings?tab=app', '/settings?tab=diagnostics',
  ];
  for (const url of routes) {
    await page.goto(url);
    await page.waitForSelector('[data-slot="sidebar-inset"]', { timeout: 30000 });
    await page.waitForTimeout(600); // data/charts settle
    // Nothing escapes the window sideways: document scrollWidth stays at the
    // viewport (html clips) AND no element's box extends past the right edge
    // — clipped content used to hide behind exactly this pair.
    const { doc, vw } = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      vw: document.documentElement.clientWidth,
    }));
    expect(doc, `${url} must not scroll the document sideways`).toBeLessThanOrEqual(vw);
    const rights = await overflowingLeafRights(page);
    expect(rights, `${url} has elements past the window edge: ${rights.join(', ')}`).toHaveLength(0);
  }
});

test('the settings tab strip wraps instead of widening the page', async ({ page }) => {
  await fakeDesktop(page);
  await page.goto('/settings?tab=profile');
  await page.waitForSelector('[data-slot="sidebar-inset"]', { timeout: 30000 });
  const list = page.locator('[data-slot="tabs-list"]');
  await expect(list).toBeVisible();
  // Two rows at the floor: the strip grows taller than its 36px single-row
  // height while staying inside the content column.
  const h = (await list.boundingBox())!.height;
  expect(h, 'tab strip must wrap to more than one row at the floor').toBeGreaterThan(40);
  const inset = (await page.locator('[data-slot="sidebar-inset"]').boundingBox())!;
  expect(inset.x + inset.width, 'inset must end inside the window').toBeLessThanOrEqual(901);
});

test('the dashboard header actions drop below the title on a tight window', async ({ page }) => {
  await fakeDesktop(page);
  await page.goto('/');
  await page.waitForSelector('[data-slot="sidebar-inset"]', { timeout: 30000 });
  const desc = page.getByText('Review activity or capture a new photo.');
  await expect(desc).toBeVisible();
  const capture = page.getByRole('button', { name: 'Capture photo' });
  await expect(capture).toBeVisible();
  const d = await desc.boundingBox();
  const b = await capture.boundingBox();
  expect(d).not.toBeNull();
  expect(b).not.toBeNull();
  const overlapX = Math.min(d!.x + d!.width, b!.x + b!.width) - Math.max(d!.x, b!.x);
  const overlapY = Math.min(d!.y + d!.height, b!.y + b!.height) - Math.max(d!.y, b!.y);
  expect(
    overlapX <= 0 || overlapY <= 0,
    `action button overlaps the header description (x=${overlapX}, y=${overlapY})`,
  ).toBe(true);
});

test('content that cannot adapt scrolls inside main, not out the window', async ({ page }) => {
  // Every real page adapts by wrapping, so pin the fallback mechanism with a
  // synthetic unshrinkable child (the case it exists for: a future data-driven
  // width, an image, a nowrap table). Wide content must scroll INSIDE main —
  // the document never scrolls sideways and vertical scrolling stays put.
  await page.setViewportSize({ width: 700, height: 600 });
  await fakeDesktop(page);
  await page.goto('/patients');
  await page.waitForSelector('[data-slot="sidebar-inset"]', { timeout: 30000 });
  const m = await page.evaluate(() => {
    const main = document.querySelector('[data-slot="page-scroll"]');
    const probe = document.createElement('div');
    probe.id = 'overflow-probe';
    probe.style.width = '2000px';
    probe.style.height = '10px';
    main!.appendChild(probe);
    return {
      mainW: main!.clientWidth,
      mainScroll: main!.scrollWidth,
      doc: document.documentElement.scrollWidth,
      vw: document.documentElement.clientWidth,
    };
  });
  expect(m.mainScroll, 'main must have sideways content to scroll').toBeGreaterThan(m.mainW);
  expect(m.doc, 'the document itself must never scroll sideways').toBeLessThanOrEqual(m.vw);
  // The escape hatch actually works: scrolling main reaches the far end.
  // Inject, measure and scroll in one go so React can't re-render the probe
  // away between steps.
  const scrolled = await page.evaluate(() => {
    const main = document.querySelector('[data-slot="page-scroll"]');
    const probe = document.createElement('div');
    probe.style.width = '2000px';
    probe.style.height = '10px';
    main!.appendChild(probe);
    main!.scrollLeft = 9999;
    const left = main!.scrollLeft;
    probe.remove();
    return left;
  });
  expect(scrolled, 'main must be horizontally scrollable').toBeGreaterThan(0);
});

test('the 130% interface scale at the floor still wraps to fit', async ({ page }) => {
  await fakeDesktop(page, '{"uiScale":130}');
  await page.goto('/settings?tab=profile');
  await page.waitForSelector('[data-slot="sidebar-inset"]', { timeout: 30000 });
  await page.waitForTimeout(800);
  const m = await page.evaluate(() => {
    const main = document.querySelector('[data-slot="page-scroll"]');
    return {
      mainW: main ? main.clientWidth : 0,
      mainScroll: main ? main.scrollWidth : 0,
      doc: document.documentElement.scrollWidth,
      vw: document.documentElement.clientWidth,
    };
  });
  expect(m.doc, 'the document itself must never scroll sideways').toBeLessThanOrEqual(m.vw);
  expect(m.mainScroll, 'zoomed content adapts by wrapping — nothing to scroll').toBeLessThanOrEqual(m.mainW);
});
