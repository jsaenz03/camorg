/**
 * Dropping multiple photos onto the patient page must never read as a frozen
 * app: the moment files land, a toast names the queue ("N photos queued —
 * you'll confirm the details for each one") and the metadata dialog opens at
 * "Photo 1 of N". During each save a sticky toast names the file and batch
 * position (wired in handleFormSubmit — the heavy compress/encrypt steps sit
 * behind the await that follows it).
 *
 * The drop is synthetic (constructed DragEvent with a DataTransfer holding
 * real JPEG bytes) — the same window-level listener the desktop shell feeds
 * once dragDropEnabled is false. Saves are NOT exercised here: the point is
 * the drop → queue → dialog sequence, not createPhoto's IPC surface.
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
    const clinician = { id: 'c1', username: 'drx', display_name: 'Dr X', role: 'admin', is_active: 1, is_pending: 0, must_change_passcode: 0, preferences: '{}', created_at: Date.now(), last_login_at: Date.now() };
    const patient = { id: 'p1', name: 'Test Patient', normalized_name: 'test patient', dob: null, photo_count: 0, deleted_photo_count: 0, created_at: Date.now(), updated_at: Date.now(), is_archived: 0, owner_clinician_id: null, is_org_shared: 0, consent_given_at: Date.now(), consent_scope: 'care', consent_expires_at: null, review_due_at: null, last_reviewed_at: null, email: null };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      plugins: {},
      transformCallback: () => Math.floor(Math.random() * 1e6),
      invoke: (cmd: string, args?: { query?: string }): Promise<unknown> => {
        const q = (args?.query || '').toLowerCase();
        if (cmd === 'plugin:sql|select') {
          if (q.includes('from patients where id')) return Promise.resolve([patient]);
          if (q.includes('from patients p')) return Promise.resolve([patient]);
          if (q.includes('count(')) return Promise.resolve([{ n: 1 }]);
          if (q.includes('from settings')) return Promise.resolve([settings]);
          if (q.includes('from clinicians')) return Promise.resolve([clinician]);
          if (q.includes('from photos')) return Promise.resolve([]);
          if (q.includes('from result_files')) return Promise.resolve([]);
          if (q.includes('from audit_log')) return Promise.resolve([]);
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
  });
}

test('dropping several photos names the queue and opens the batch dialog', async ({ page }) => {
  await fakeIpc(page);
  await page.goto('/patients/view?id=p1');

  // The upload button must be on the page before its window-level drop
  // listeners are worth exercising.
  await page.getByRole('button', { name: 'Upload' }).waitFor({ state: 'visible', timeout: 20000 });

  await page.evaluate(() => {
    // Real JPEG bytes straight from the browser's own encoder — acceptFiles
    // only checks mime + size, but the dialog preview decodes the file.
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const [, b64] = canvas.toDataURL('image/jpeg').split(',');
    const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
    const dt = new DataTransfer();
    for (const name of ['IMG_one.jpg', 'IMG_two.jpg']) {
      dt.items.add(new File([bytes], name, { type: 'image/jpeg' }));
    }
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt }));
  });

  // The queue is announced immediately — the "frozen app" fix.
  await expect(page.getByText(/2 photos queued/)).toBeVisible();
  // And the first metadata dialog opens at position 1 of 2.
  await expect(page.getByRole('heading', { name: 'Photo 1 of 2' })).toBeVisible();
  await expect(page.getByText(/IMG_one\.jpg/).first()).toBeVisible();
  await expect(page.getByText(/saved to Test Patient/)).toBeVisible();
});
