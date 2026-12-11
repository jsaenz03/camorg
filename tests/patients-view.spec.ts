/**
 * The patients grid/table toggle is a per-clinician preference: it survives
 * navigating away from the page (and app restarts, since it lives in the
 * clinicians.preferences JSON like navLayout/uiScale).
 *
 * The fake IPC keeps the clinician row's preferences mutable so the
 * UPDATE from updatePreferences is really round-tripped, not assumed.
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
    const patient = { id: 'p1', name: 'Test Patient', photo_count: 1, deleted_photo_count: 0, created_at: Date.now(), updated_at: Date.now(), is_archived: 0 };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      plugins: {},
      transformCallback: () => Math.floor(Math.random() * 1e6),
      invoke: (cmd: string, args?: { query?: string; values?: unknown[] }): Promise<unknown> => {
        const q = (args?.query || '').toLowerCase();
        if (cmd === 'plugin:sql|select') {
          // The patients-list query must be matched before the generic
          // count( branch: its SELECT carries a correlated COUNT(*)
          // subquery (patient_shares), so a count-first check feeds the
          // list a bogus {n:1} row whose missing created_at crashes the
          // table's date formatting.
          if (q.includes('from patients p') && q.includes('consent_scope')) return Promise.resolve([patient]);
          if (q.includes('count(')) return Promise.resolve([{ n: 1 }]);
          if (q.includes('from settings')) return Promise.resolve([settings]);
          if (q.includes('from clinicians')) return Promise.resolve([clinician]);
          if (q.includes('from photos')) return Promise.resolve([]);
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

test('patients grid/table choice survives navigating away and back', async ({ page }) => {
  await fakeIpc(page);
  await page.goto('/patients');
  const grid = page.getByRole('tab', { name: 'Grid view' });
  const table = page.getByRole('tab', { name: 'Table view' });
  await grid.waitFor({ state: 'visible', timeout: 20000 });
  await expect(grid).toHaveAttribute('data-state', 'active'); // default

  await table.click();
  await expect(table).toHaveAttribute('data-state', 'active', { timeout: 5000 }); // saved + refreshed

  await page.goto('/');
  await page.goto('/patients');
  await grid.waitFor({ state: 'visible', timeout: 20000 });
  await expect(table).toHaveAttribute('data-state', 'active'); // still table after remount
});
