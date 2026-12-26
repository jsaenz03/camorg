/**
 * Auth Service Implementation (Tauri SQLite)
 *
 * PBKDF2-hashed passcodes, web-storage-backed sessions (sessionStorage by
 * default; localStorage when "Keep me signed in" is ticked so the session
 * survives app restarts), role-based admin methods, and the invitation flow
 * (token + precreated kinds).
 */

import { v4 as uuidv4 } from 'uuid';
import { invoke } from '@tauri-apps/api/core';
import type { Clinician, ClinicianRow, ClinicianRole } from '@/types/clinician';
import { UI_SCALE_MAX, UI_SCALE_MIN, UI_SCALE_STEP } from '@/types/clinician';
import { DEFAULT_PHOTO_SORT, isPhotoSort } from '@/lib/photo/photo-sort';
import type { Invitation, AppSettings, InvitationKind } from '@/types/invitation';
import type {
  ClinicianRegister,
  ClinicianLogin,
  InvitationCreate,
  InvitationAccept,
  SettingsUpdate,
} from '@/lib/validators/schemas';
import {
  clinicianRegisterSchema,
  clinicianLoginSchema,
  invitationCreateSchema,
  invitationAcceptSchema,
  settingsUpdateSchema,
  logoDataUrlSchema,
} from '@/lib/validators/schemas';
import type { IAuthService, SessionInfo } from '@/specs/001-role-you-are/contracts/auth-service';
import { getDB, ensureBootstrapped } from '@/lib/db/database';
import { resolveRegistrationMode } from '@/lib/services/registration-policy';
import { hashPasscode, verifyPasscode, randomToken, sha256Hex } from '@/lib/utils/crypto';
// Approvals/settings changes move the alert counts (pending signups, review
// windows) — refetch the sidebar/dashboard counters immediately.
import { notifyAttentionChanged } from '@/lib/services/attention-events';
// Leaf module (no imports of its own), so this adds no import cycle.
import { clearThumbCache } from '@/lib/services/thumb-cache';
import {
  NotAuthenticatedError,
  PermissionDeniedError,
  InvalidCredentialsError,
  AlreadyExistsError,
  SessionExpiredError,
  ConfirmationError,
  ValidationError,
  NotFoundError,
} from '@/lib/validators/errors';

const SESSION_KEY = 'camog.session';
/** Remembered sign-in details (username + passcode) for the login form. */
const REMEMBERED_LOGIN_KEY = 'camog.rememberedLogin';
const DEFAULT_SESSION_TIMEOUT_MS = 30 * 60 * 1000;
/** Sentinel expiry for the "Never sign me out" preference (~year 287396). */
const NEVER_EXPIRES = Number.MAX_SAFE_INTEGER;

interface StoredSession {
  clinicianId: string;
  expiresAt: number; // unix ms
  /** true → localStorage (survives app restarts); false/absent → sessionStorage. */
  remember?: boolean;
}

/**
 * Trust-boundary guard for the personal auto-logout preference: null means
 * "use the organisation default", 0 means "never sign me out", anything else
 * must be a finite non-negative integer (ms).
 */
function sanitiseAutoLogoutTimeout(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

/**
 * Trust-boundary guard for the interface scale: a finite percentage inside
 * the slider's range, rounded to a 5% stop. Anything else falls back to
 * the 100% default.
 */
function sanitiseUiScale(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 100;
  return Math.min(
    UI_SCALE_MAX,
    Math.max(UI_SCALE_MIN, Math.round(value / UI_SCALE_STEP) * UI_SCALE_STEP),
  );
}

/** Effective auto-logout: the user's own choice, else the org-wide default. */
function resolveSessionTimeoutMs(userMs: number | null, orgMs: number): number {
  return userMs ?? orgMs;
}

/** Absolute expiry timestamp for a timeout (0 = never → far-future sentinel). */
function expiryFromTimeout(timeoutMs: number, nowMs = Date.now()): number {
  return timeoutMs === 0 ? NEVER_EXPIRES : nowMs + timeoutMs;
}

// ----- row mappers (strip hash before returning) -----

function parsePreferences(json: string): Clinician['preferences'] {
  try {
    const parsed = JSON.parse(json) as Partial<Clinician['preferences']>;
    return {
      theme: parsed.theme ?? 'system',
      defaultBodyPart: parsed.defaultBodyPart ?? null,
      autoCompressPhotos: parsed.autoCompressPhotos ?? false,
      showDeletedPhotos: parsed.showDeletedPhotos ?? false,
      autoLogoutTimeoutMs: sanitiseAutoLogoutTimeout(parsed.autoLogoutTimeoutMs),
      navLayout:
        parsed.navLayout === 'right' || parsed.navLayout === 'top'
          ? parsed.navLayout
          : 'left',
      uiScale: sanitiseUiScale(parsed.uiScale),
      patientsView: parsed.patientsView === 'table' ? 'table' : 'grid',
      photosView: parsed.photosView === 'carousel' ? 'carousel' : 'bento',
      photosGroupByMonth: parsed.photosGroupByMonth === true,
      photosSort: isPhotoSort(parsed.photosSort) ? parsed.photosSort : DEFAULT_PHOTO_SORT,
      diagnosesView: parsed.diagnosesView === 'carousel' ? 'carousel' : 'grid',
      diagnosesSort: isPhotoSort(parsed.diagnosesSort) ? parsed.diagnosesSort : DEFAULT_PHOTO_SORT,
      diagnosesTabSelection: Array.isArray(parsed.diagnosesTabSelection)
        ? parsed.diagnosesTabSelection.filter((d): d is string => typeof d === 'string')
        : null,
      dashboardWidgets: Array.isArray(parsed.dashboardWidgets)
        ? parsed.dashboardWidgets.filter((w): w is string => typeof w === 'string')
        : null,
    };
  } catch {
    return {
      theme: 'system',
      defaultBodyPart: null,
      autoCompressPhotos: false,
      showDeletedPhotos: false,
      autoLogoutTimeoutMs: null,
      navLayout: 'left',
      uiScale: 100,
      patientsView: 'grid',
      photosView: 'bento',
      photosGroupByMonth: false,
      photosSort: DEFAULT_PHOTO_SORT,
      diagnosesView: 'grid',
      diagnosesSort: DEFAULT_PHOTO_SORT,
      diagnosesTabSelection: null,
      dashboardWidgets: null,
    };
  }
}

function rowToClinician(row: Record<string, unknown> | ClinicianRow): Clinician {
  const r = row as Record<string, unknown>;
  return {
    id: r.id as string,
    username: r.username as string,
    displayName: r.display_name as string,
    role: (r.role as ClinicianRole) ?? 'clinician',
    isActive: Boolean(r.is_active ?? 1),
    isPending: Boolean(r.is_pending ?? 0),
    mustChangePasscode: Boolean(r.must_change_passcode ?? 0),
    preferences: parsePreferences((r.preferences as string) || '{}'),
    createdAt: new Date(r.created_at as number),
    lastLoginAt:
      r.last_login_at != null ? new Date(r.last_login_at as number) : null,
    passcodeChangedAt:
      r.passcode_changed_at != null
        ? new Date(r.passcode_changed_at as number)
        : null,
    sessionExpiresAt:
      r.session_expires_at != null
        ? new Date(r.session_expires_at as number)
        : null,
  };
}

function rowToClinicianWithHash(row: Record<string, unknown>): ClinicianRow {
  const base = rowToClinician(row);
  return {
    ...base,
    passcodeHash: row.passcode_hash as string,
    preferencesJson: (row.preferences as string) || '{}',
  };
}

/**
 * Maps an already-mapped ClinicianRow back to the public Clinician shape.
 * Passing a ClinicianRow through rowToClinician instead would feed
 * parsePreferences an object (its JSON.parse throws) and silently fall back
 * to default preferences — the bug that made saved settings toggles never
 * appear to change.
 */
function clinicianRowToPublic(row: ClinicianRow): Clinician {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    isActive: row.isActive,
    isPending: row.isPending,
    mustChangePasscode: row.mustChangePasscode,
    preferences: parsePreferences(row.preferencesJson),
    createdAt: row.createdAt,
    lastLoginAt: row.lastLoginAt,
    passcodeChangedAt: row.passcodeChangedAt,
    sessionExpiresAt: row.sessionExpiresAt,
  };
}

function rowToInvitation(row: Record<string, unknown>): Invitation {
  return {
    id: row.id as string,
    token: row.token as string,
    kind: (row.kind as InvitationKind) ?? 'token',
    username: row.username as string,
    displayName: row.display_name as string,
    role: (row.role as ClinicianRole) ?? 'clinician',
    mustChangePasscode: Boolean(row.must_change_passcode ?? 0),
    invitedBy: row.invited_by as string,
    createdAt: new Date(row.created_at as number),
    expiresAt: new Date(row.expires_at as number),
    acceptedAt:
      row.accepted_at != null ? new Date(row.accepted_at as number) : null,
    acceptedBy: (row.accepted_by as string) ?? null,
  };
}

function rowToSettings(row: Record<string, unknown>): AppSettings {
  return {
    sessionTimeoutMs: row.session_timeout_ms as number,
    allowPublicSignup: Boolean(row.allow_public_signup),
    orgName: row.org_name as string,
    idleLockTimeoutMs: (row.idle_lock_timeout_ms as number) ?? 300_000,
    brandPrimary: (row.brand_primary as string | null) ?? null,
    brandAccent: (row.brand_accent as string | null) ?? null,
    logoDataUrl: (row.logo_data_url as string | null) ?? null,
    reviewWarningDays: (row.review_warning_days as number) ?? 7,
    reviewStaleDays: (row.review_stale_days as number) ?? 90,
    closeToTray: ((row.close_to_tray as number | null) ?? 1) !== 0,
    updatedAt: new Date(row.updated_at as number),
  };
}

// ----- session helpers -----

function readSession(): StoredSession | null {
  if (typeof window === 'undefined') return null;
  try {
    // sessionStorage first (this-run sessions), then a remembered
    // localStorage session from a previous app run.
    const raw =
      sessionStorage.getItem(SESSION_KEY) ?? localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSession;
    if (!parsed?.clinicianId || typeof parsed.expiresAt !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSession(session: StoredSession | null): void {
  if (typeof window === 'undefined') return;
  // Always clear both storages so a stale copy in the other one can't
  // resurrect a session that was replaced or ended.
  sessionStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(SESSION_KEY);
  if (session) {
    const target = session.remember ? localStorage : sessionStorage;
    target.setItem(SESSION_KEY, JSON.stringify(session));
  }
}

// ----- remembered sign-in details (login-form prefill) -----

interface RememberedLogin {
  username: string;
}

/**
 * Stores the username only. An earlier revision also stored the passcode;
 * that shape is still read (username kept, passcode ignored) but is never
 * written again — a readable localStorage must not yield a working
 * credential for an app holding patient photos.
 */
function readRememberedLogin(): RememberedLogin | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(REMEMBERED_LOGIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RememberedLogin>;
    if (typeof parsed?.username !== 'string') {
      return null;
    }
    return { username: parsed.username };
  } catch {
    return null;
  }
}

function writeRememberedLogin(details: RememberedLogin): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(REMEMBERED_LOGIN_KEY, JSON.stringify(details));
}

function clearRememberedLogin(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(REMEMBERED_LOGIN_KEY);
}

/** Drop remembered details that no longer authenticate (e.g. account gone). */
function clearStaleRememberedLogin(attempted: ClinicianLogin): void {
  const remembered = readRememberedLogin();
  if (remembered && remembered.username === attempted.username) {
    clearRememberedLogin();
  }
}

// ============================================================
// Service
// ============================================================

export class AuthService implements IAuthService {
  /**
   * Brute-force damper: after MAX_FAILED_LOGINS consecutive failures, further
   * attempts are refused for a short cooldown. In-memory (per webview
   * process); PBKDF2 cost remains the main slowdown. ponytail: a persistent
   * per-account lockout needs a DB column + admin unlock flow.
   */
  private static readonly MAX_FAILED_LOGINS = 5;
  private static readonly LOGIN_COOLDOWN_MS = 30_000;
  private failedLogins = 0;
  private loginBlockedUntil = 0;

  /**
   * Same damper for invite-code resolution: the code is only 8 readable
   * characters, so wrong guesses (signup form, accept form) cool down like
   * failed logins instead of allowing unlimited online guessing.
   */
  private static readonly MAX_FAILED_INVITES = 5;
  private static readonly INVITE_COOLDOWN_MS = 30_000;
  private failedInvites = 0;
  private inviteBlockedUntil = 0;

  private registerFailedLogin(): void {
    this.failedLogins += 1;
    if (this.failedLogins >= AuthService.MAX_FAILED_LOGINS) {
      this.loginBlockedUntil = Date.now() + AuthService.LOGIN_COOLDOWN_MS;
      this.failedLogins = 0;
    }
  }

  private registerFailedInvite(): void {
    this.failedInvites += 1;
    if (this.failedInvites >= AuthService.MAX_FAILED_INVITES) {
      this.inviteBlockedUntil = Date.now() + AuthService.INVITE_COOLDOWN_MS;
      this.failedInvites = 0;
    }
  }

  // ---------- session helpers ----------

  private async getCurrentRow(): Promise<ClinicianRow | null> {
    const session = readSession();
    if (!session) return null;
    if (Date.now() > session.expiresAt) {
      await this.logout();
      throw new SessionExpiredError();
    }
    const db = await getDB();
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM clinicians WHERE id = $1',
      [session.clinicianId],
    );
    if (!rows.length) {
      writeSession(null);
      return null;
    }
    // Re-validate account state on every read: a deactivated or still-pending
    // account must not keep an unexpired stored session (incl. a remembered
    // localStorage session surviving app restarts).
    const row = rows[0];
    if (!row.is_active || row.is_pending) {
      writeSession(null);
      return null;
    }
    return rowToClinicianWithHash(row);
  }

  private async requireCurrentRow(): Promise<ClinicianRow> {
    const row = await this.getCurrentRow();
    if (!row) throw new NotAuthenticatedError();
    return row;
  }

  private async requireAdmin(): Promise<ClinicianRow> {
    const row = await this.requireCurrentRow();
    if (row.role !== 'admin') throw new PermissionDeniedError('Admin access required');
    return row;
  }

  // ---------- settings ----------

  async getSettings(): Promise<AppSettings> {
    const db = await getDB();
    const rows = await db.select<Record<string, unknown>[]>(
      "SELECT * FROM settings WHERE id = 'app'",
    );
    if (!rows.length) {
      // Mirror the seeded default (migrations 002 → 005/012): public signup
      // open, so a codeless path exists even on a DB missing its settings row.
      return {
        sessionTimeoutMs: DEFAULT_SESSION_TIMEOUT_MS,
        allowPublicSignup: true,
        orgName: 'Camog',
        idleLockTimeoutMs: 300_000,
        brandPrimary: null,
        brandAccent: null,
        logoDataUrl: null,
        reviewWarningDays: 7,
        reviewStaleDays: 90,
        closeToTray: true,
        updatedAt: new Date(),
      };
    }
    return rowToSettings(rows[0]);
  }

  async updateSettings(patch: SettingsUpdate): Promise<AppSettings> {
    await this.requireAdmin();
    const validated = settingsUpdateSchema.parse(patch);
    const current = await this.getSettings();
    const next: AppSettings = {
      sessionTimeoutMs: validated.sessionTimeoutMs ?? current.sessionTimeoutMs,
      allowPublicSignup: validated.allowPublicSignup ?? current.allowPublicSignup,
      orgName: validated.orgName ?? current.orgName,
      idleLockTimeoutMs: validated.idleLockTimeoutMs ?? current.idleLockTimeoutMs,
      brandPrimary: validated.brandPrimary !== undefined ? validated.brandPrimary : current.brandPrimary,
      brandAccent: validated.brandAccent !== undefined ? validated.brandAccent : current.brandAccent,
      logoDataUrl: current.logoDataUrl,
      reviewWarningDays: validated.reviewWarningDays ?? current.reviewWarningDays,
      reviewStaleDays: validated.reviewStaleDays ?? current.reviewStaleDays,
      closeToTray: validated.closeToTray ?? current.closeToTray,
      updatedAt: new Date(),
    };
    const db = await getDB();
    await db.execute(
      `UPDATE settings
         SET session_timeout_ms = $1,
             allow_public_signup = $2,
             org_name = $3,
             idle_lock_timeout_ms = $4,
             brand_primary = $5,
             brand_accent = $6,
             review_warning_days = $7,
             review_stale_days = $8,
             close_to_tray = $9,
             updated_at = $10
       WHERE id = 'app'`,
      [
        next.sessionTimeoutMs,
        next.allowPublicSignup ? 1 : 0,
        next.orgName,
        next.idleLockTimeoutMs,
        next.brandPrimary,
        next.brandAccent,
        next.reviewWarningDays,
        next.reviewStaleDays,
        next.closeToTray ? 1 : 0,
        next.updatedAt.getTime(),
      ],
    );
    // Security-relevant deltas get a trail entry (attribution: the admin
    // above); branding/review-window tweaks stay unlogged to avoid noise.
    const securityChanges: string[] = [];
    if (next.allowPublicSignup !== current.allowPublicSignup) {
      securityChanges.push(`public signup ${next.allowPublicSignup ? 'opened' : 'closed'}`);
    }
    if (next.sessionTimeoutMs !== current.sessionTimeoutMs) {
      securityChanges.push(`session timeout ${Math.round(next.sessionTimeoutMs / 60000)} min`);
    }
    if (next.idleLockTimeoutMs !== current.idleLockTimeoutMs) {
      securityChanges.push(
        `idle lock ${next.idleLockTimeoutMs === 0 ? 'off' : `${Math.round(next.idleLockTimeoutMs / 60000)} min`}`,
      );
    }
    if (securityChanges.length > 0) {
      const { auditService } = await import('@/lib/services/audit-service');
      void auditService.record('admin.settings_change', {
        detail: securityChanges.join(' · '),
      });
    }
    // The warning/stale windows redefine when alerts are due — refresh now.
    notifyAttentionChanged();
    return next;
  }

  /** The business logo (inline data URL, downscaled by the UI). Written
   *  through this dedicated setter — never updateSettings() — so the base64
   *  blob stays out of the settings form payload and its schema. */
  async setLogo(dataUrl: string | null): Promise<AppSettings> {
    await this.requireAdmin();
    const validated = logoDataUrlSchema.parse(dataUrl);
    const db = await getDB();
    await db.execute(
      `UPDATE settings SET logo_data_url = $1, updated_at = $2 WHERE id = 'app'`,
      [validated, Date.now()],
    );
    return this.getSettings();
  }

  // ---------- registration ----------

  async register(data: ClinicianRegister, inviteToken?: string): Promise<Clinician> {
    const validated = clinicianRegisterSchema.parse(data);
    // Fresh install: the env bootstrap may still be inserting the first admin.
    // Wait for it so the mode decision below sees the final user count.
    await ensureBootstrapped();

    const settings = await this.getSettings();
    const mode = resolveRegistrationMode({
      userCount: await this.countUsers(),
      allowPublicSignup: settings.allowPublicSignup,
      inviteToken,
    });

    let role: ClinicianRole = 'clinician';
    let mustChangePasscode = false;
    // first-admin and invite accounts are usable immediately; public signups
    // stay pending until an admin approves them (Settings → Users).
    let isActive = true;
    let isPending = false;
    let invitation: Invitation | null = null;

    if (mode === 'first-admin') {
      role = 'admin';
    } else if (mode === 'invite') {
      invitation = await this.resolveInvitation(inviteToken!);
      if (invitation.acceptedAt) {
        throw new AlreadyExistsError('This invite code has already been used.');
      }
      role = invitation.role;
      mustChangePasscode = invitation.mustChangePasscode;
    } else {
      isActive = false;
      isPending = true;
    }

    await this.assertUsernameAvailable(validated.username);

    const id = uuidv4();
    const nowMs = Date.now();
    const passcodeHash = await hashPasscode(validated.passcode);
    const preferencesJson = JSON.stringify({
      theme: 'system',
      defaultBodyPart: null,
      autoCompressPhotos: false,
      showDeletedPhotos: false,
    });

    const db = await getDB();
    await db.execute(
      `INSERT INTO clinicians
         (id, username, passcode_hash, display_name, role, is_active,
          is_pending, must_change_passcode, preferences, created_at,
          last_login_at, session_expires_at, passcode_changed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULL)`,
      [
        id,
        validated.username,
        passcodeHash,
        validated.displayName,
        role,
        isActive ? 1 : 0,
        isPending ? 1 : 0,
        mustChangePasscode ? 1 : 0,
        preferencesJson,
        nowMs,
        isActive ? nowMs : null, // last_login_at only once they can actually log in
        isActive ? nowMs + settings.sessionTimeoutMs : null,
      ],
    );

    if (invitation) {
      await this.markInvitationAccepted(inviteToken!, id);
    }

    if (isActive) {
      await this.startSession(id, settings.sessionTimeoutMs);
    }

    // Pre-auth event: no session existed when registration began, so the
    // entry is attributed to the new account itself, not a signed-in actor.
    const { auditService } = await import('@/lib/services/audit-service');
    void auditService.record('auth.signup', {
      entityType: 'clinician',
      entityId: id,
      clinicianId: id,
      clinicianName: validated.displayName,
      detail: `${validated.username} (${invitation ? 'via invite' : 'self-signup'})`,
    });

    const created = await this.getClinicianById(id);
    return created!;
  }

  // ---------- login / logout ----------

  async login(data: ClinicianLogin): Promise<SessionInfo> {
    if (Date.now() < this.loginBlockedUntil) {
      const secs = Math.ceil((this.loginBlockedUntil - Date.now()) / 1000);
      throw new PermissionDeniedError(`Too many failed attempts. Try again in ${secs}s.`);
    }
    const validated = clinicianLoginSchema.parse(data);
    const db = await getDB();
    // On a fresh install the env bootstrap (first admin) is fired in the
    // background when the DB opens — the very first login can race it and
    // falsely report invalid credentials. Wait for it before checking.
    await ensureBootstrapped();
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM clinicians WHERE username = $1',
      [validated.username],
    );

    // ponytail: identical error for "no such user" and "wrong passcode" —
    // don't leak which one it is.
    const row = rows[0];
    if (!row) {
      this.registerFailedLogin();
      clearStaleRememberedLogin(validated);
      throw new InvalidCredentialsError('Invalid username or passcode');
    }

    const clinicianRow = rowToClinicianWithHash(row);

    // Verify the passcode before revealing any account state — pending or
    // deactivated shouldn't be confirmable without knowing the credentials.
    const ok = await verifyPasscode(validated.passcode, clinicianRow.passcodeHash);
    if (!ok) {
      this.registerFailedLogin();
      // A wrong passcode says nothing about the remembered username — keep it.
      throw new InvalidCredentialsError('Invalid username or passcode');
    }

    this.failedLogins = 0;
    this.loginBlockedUntil = 0;

    if (clinicianRow.isPending) {
      throw new PermissionDeniedError(
        'Your account is awaiting administrator approval.',
      );
    }
    if (!clinicianRow.isActive) {
      clearStaleRememberedLogin(validated);
      throw new InvalidCredentialsError('This account has been deactivated.');
    }

    const settings = await this.getSettings();
    const nowMs = Date.now();
    const timeoutMs = resolveSessionTimeoutMs(
      parsePreferences(clinicianRow.preferencesJson).autoLogoutTimeoutMs,
      settings.sessionTimeoutMs,
    );
    const expiresAt = expiryFromTimeout(timeoutMs, nowMs);
    await db.execute(
      'UPDATE clinicians SET last_login_at = $1, session_expires_at = $2 WHERE id = $3',
      [nowMs, expiresAt, clinicianRow.id],
    );
    await this.startSession(clinicianRow.id, timeoutMs, validated.rememberMe ?? false);

    // A staged recovery restore ("Forgot passcode?" → restore from backup →
    // Restart later) is moot once real credentials work again — and leaving
    // it in place would roll the database back to the backup at the next
    // launch, silently discarding everything saved in between. (After a
    // restart that applied it, the staged file is already consumed, so this
    // is a no-op for the recovery flow itself.)
    await this.removeStagedRestore().catch(() => {});

    const { auditService } = await import('@/lib/services/audit-service');
    void auditService.record('auth.login', {
      entityType: 'clinician',
      entityId: clinicianRow.id,
      detail: clinicianRow.username,
    });

    // Store or drop the login-form prefill per the tickbox. Written only
    // after a successful login so a typo never overwrites good details.
    if (validated.rememberLogin) {
      writeRememberedLogin({ username: validated.username });
    } else {
      clearRememberedLogin();
    }

    return {
      clinicianId: clinicianRow.id,
      username: clinicianRow.username,
      displayName: clinicianRow.displayName,
      role: clinicianRow.role,
      loginAt: new Date(nowMs),
      expiresAt: new Date(expiresAt),
    };
  }

  async logout(): Promise<void> {
    const session = readSession();
    writeSession(null);
    // A different clinician may sign in next: decrypted thumbnails must not
    // outlive the session that was authorised to see them. The notifications
    // singleton holds patient-identifying alert items with the same lifetime
    // problem — dynamic import (as with audit-service below) because the
    // hooks module pulls this one in transitively.
    clearThumbCache();
    void import('@/lib/hooks/use-notifications').then((m) => m.resetNotificationsState());
    if (session) {
      try {
        const { auditService } = await import('@/lib/services/audit-service');
        // Awaited so the entry is on disk before logout completes — a
        // fire-and-forget write here could be lost to an app quit.
        await auditService.record('auth.logout', {
          entityType: 'clinician',
          entityId: session.clinicianId,
        });
        const db = await getDB();
        await db.execute(
          'UPDATE clinicians SET session_expires_at = NULL WHERE id = $1',
          [session.clinicianId],
        );
      } catch {
        // best-effort; session is already cleared client-side
      }
    }
  }

  /** Login-form prefill for this device ("Remember my sign-in details"). */
  getRememberedLogin(): RememberedLogin | null {
    return readRememberedLogin();
  }

  async getCurrentSession(): Promise<SessionInfo | null> {
    try {
      const row = await this.getCurrentRow();
      if (!row) return null;
      return {
        clinicianId: row.id,
        username: row.username,
        displayName: row.displayName,
        role: row.role,
        loginAt: row.lastLoginAt ?? new Date(),
        expiresAt: row.sessionExpiresAt ?? new Date(0),
      };
    } catch (err) {
      if (err instanceof SessionExpiredError) return null;
      throw err;
    }
  }

  async isAuthenticated(): Promise<boolean> {
    try {
      const session = await this.getCurrentSession();
      return session !== null;
    } catch {
      return false;
    }
  }

  async refreshSession(): Promise<Date> {
    const row = await this.requireCurrentRow();
    const settings = await this.getSettings();
    const timeoutMs = resolveSessionTimeoutMs(
      parsePreferences(row.preferencesJson).autoLogoutTimeoutMs,
      settings.sessionTimeoutMs,
    );
    const expiresAt = expiryFromTimeout(timeoutMs);
    const db = await getDB();
    await db.execute(
      'UPDATE clinicians SET session_expires_at = $1 WHERE id = $2',
      [expiresAt, row.id],
    );
    // Preserve the remember flag so extending can't silently downgrade a
    // remembered session back to this-run-only storage.
    writeSession({ clinicianId: row.id, expiresAt, remember: readSession()?.remember });
    return new Date(expiresAt);
  }

  async changePasscode(currentPasscode: string, newPasscode: string): Promise<void> {
    const row = await this.requireCurrentRow();

    const ok = await verifyPasscode(currentPasscode, row.passcodeHash);
    if (!ok) throw new InvalidCredentialsError('Current passcode is incorrect');

    if (currentPasscode === newPasscode) {
      throw new ValidationError('New passcode must differ from the current one');
    }

    const newHash = await hashPasscode(newPasscode);
    const nowMs = Date.now();
    const db = await getDB();
    await db.execute(
      `UPDATE clinicians
         SET passcode_hash = $1,
             must_change_passcode = 0,
             passcode_changed_at = $2
       WHERE id = $3`,
      [newHash, nowMs, row.id],
    );

    // The login-form prefill stores the username only, so a passcode change
    // leaves it valid — nothing to rewrite.
  }

  /**
   * Check the signed-in clinician's passcode without starting a new session.
   * Used by the idle privacy lock to re-authenticate in place. Throws
   * NotAuthenticatedError when nobody is signed in.
   */
  async verifyCurrentPasscode(passcode: string): Promise<boolean> {
    const row = await this.requireCurrentRow();
    return verifyPasscode(passcode, row.passcodeHash);
  }

  async resetApp(confirmationPhrase: string): Promise<void> {
    if (confirmationPhrase !== 'DELETE ALL DATA') {
      throw new ConfirmationError('Type "DELETE ALL DATA" to confirm');
    }
    // The reset wipes the in-DB audit trail along with everything else (by
    // design — it is the factory reset), so the event's surviving trace is
    // this diagnostics entry, mirrored to the rotating camog.log outside the
    // database. Recorded first, so even a half-finished wipe leaves the mark.
    await invoke('record_web_diagnostic', {
      level: 'info',
      source: 'factory-reset',
      message:
        'App data reset from the login screen: database, accounts, patients, photos and the audit trail were wiped',
    }).catch((err: unknown) => {
      console.warn('[resetApp] durable reset trace could not be written:', err);
    });
    writeSession(null);
    clearRememberedLogin();
    // A staged one-click restore (Settings, or the sign-in screen's
    // recovery-by-restore) must not resurrect the data this reset is about
    // to delete — the boot swap would apply it at the next launch.
    await this.removeStagedRestore().catch(() => {});
    // Photos and backups are patient data too — deleting only the DB rows
    // left the JPEGs on disk as unreferenced PHI. Best-effort (a dead storage
    // dir must not block the row wipe); failures are logged.
    await this.wipePhotoFiles().catch((err) => {
      console.warn('[resetApp] photo-file wipe incomplete:', err);
    });
    const db = await getDB();
    // patient_shares must come before patients (FK-less, but logically
    // dependent). audit_log holds patient names/history — it resets as well.
    for (const table of ['patient_shares', 'photos', 'patients', 'subparts', 'invitations', 'clinicians', 'audit_log']) {
      await db.execute(`DELETE FROM ${table}`);
    }
    // Full factory reset of org settings (incl. the storage override and the
    // business branding); the licence columns stay so a dev reset doesn't
    // force reactivation. allow_public_signup returns to the fresh-install
    // default (open, per migrations 005/012) so a reset device behaves like a
    // new one: anyone can request access, accounts stay pending until an
    // admin approves them.
    await db.execute(
      `UPDATE settings
          SET allow_public_signup = 1, org_name = 'Camog', photos_dir = NULL,
              brand_primary = NULL, brand_accent = NULL, logo_data_url = NULL, updated_at = $1
        WHERE id = 'app'`,
      [Date.now()],
    );
  }

  /**
   * Best-effort removal of a staged one-click restore (camog.restore and its
   * sqlite siblings) from the app config dir. Two callers: the factory reset
   * (a surviving stage would resurrect the wiped data at the next boot) and
   * a successful login (real credentials working again makes a pending
   * recovery restore moot). Outside Tauri (web export) appConfigDir rejects
   * and the caller's catch swallows it.
   */
  private async removeStagedRestore(): Promise<void> {
    const { appConfigDir, join } = await import('@tauri-apps/api/path');
    const { remove } = await import('@tauri-apps/plugin-fs');
    const base = await appConfigDir();
    for (const suffix of ['', '-wal', '-shm', '.tmp']) {
      await remove(await join(base, `camog.restore${suffix}`)).catch(() => {});
    }
  }

  /**
   * Delete Camog-owned files from the photos dir. Only uuid-named photos and
   * timestamped backups are removed, so a folder shared with other content
   * keeps it.
   */
  private async wipePhotoFiles(): Promise<void> {
    const { getPhotosDir } = await import('@/lib/db/database');
    const { readDir, remove } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');
    const dir = await getPhotosDir();
    const entries = await readDir(dir);
    const photoFile = /^[0-9a-f-]{36}\.(thumb\.)?jpg$/i;
    const backupFile = /^camog-backup-\d{14}\.db$/;
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      if (!photoFile.test(entry.name) && !backupFile.test(entry.name)) continue;
      await remove(await join(dir, entry.name));
    }
  }

  async getCurrentClinician(): Promise<Clinician> {
    const row = await this.requireCurrentRow();
    return clinicianRowToPublic(row);
  }

  async updatePreferences(
    preferences: Partial<Clinician['preferences']>,
  ): Promise<Clinician> {
    const row = await this.requireCurrentRow();
    // Merge over the stored JSON so sibling preferences survive each save.
    const next = { ...parsePreferences(row.preferencesJson), ...preferences };
    next.autoLogoutTimeoutMs = sanitiseAutoLogoutTimeout(next.autoLogoutTimeoutMs);
    const db = await getDB();
    const result = await db.execute(
      'UPDATE clinicians SET preferences = $1 WHERE id = $2',
      [JSON.stringify(next), row.id],
    );
    if (result.rowsAffected === 0) {
      throw new Error('Failed to save preference: clinician row not found');
    }
    return { ...clinicianRowToPublic(row), preferences: next };
  }

  // ---------- user administration (admin) ----------

  async listUsers(): Promise<Clinician[]> {
    await this.requireAdmin();
    const db = await getDB();
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM clinicians ORDER BY created_at ASC',
    );
    return rows.map(rowToClinician);
  }

  async setUserActive(id: string, active: boolean): Promise<Clinician> {
    const admin = await this.requireAdmin();
    if (id === admin.id) {
      throw new ValidationError('You cannot deactivate your own account');
    }
    const db = await getDB();
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM clinicians WHERE id = $1',
      [id],
    );
    if (!rows.length) throw new NotFoundError(`User not found: ${id}`);
    // Activating (approving) or deactivating both clear the pending flag:
    // the admin has made a decision either way. Deactivation also ends any
    // server-side session so the stored web-storage session dies on its next
    // read (defense-in-depth alongside the getCurrentRow state check).
    await db.execute(
      'UPDATE clinicians SET is_active = $1, is_pending = 0, session_expires_at = NULL WHERE id = $2',
      [active ? 1 : 0, id],
    );
    const { auditService } = await import('@/lib/services/audit-service');
    void auditService.record('admin.user_activation', {
      entityType: 'clinician',
      entityId: id,
      detail: `${rows[0].username as string} ${active ? 'approved' : 'deactivated'}`,
    });
    notifyAttentionChanged();
    return rowToClinician((await this.getClinicianRow(id))!);
  }

  async setUserRole(id: string, role: ClinicianRole): Promise<Clinician> {
    const admin = await this.requireAdmin();
    if (id === admin.id) {
      throw new ValidationError('Use the role switch in app settings to change your own role');
    }
    const db = await getDB();
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM clinicians WHERE id = $1',
      [id],
    );
    if (!rows.length) throw new NotFoundError(`User not found: ${id}`);
    await db.execute('UPDATE clinicians SET role = $1 WHERE id = $2', [role, id]);
    const { auditService } = await import('@/lib/services/audit-service');
    void auditService.record('admin.role_change', {
      entityType: 'clinician',
      entityId: id,
      detail: `${rows[0].username as string}: ${rows[0].role as string} → ${role}`,
    });
    return rowToClinician((await this.getClinicianRow(id))!);
  }

  /**
   * Admin resets another clinician's forgotten passcode: sets a generated
   * temporary passcode (policy-compliant, shown to the admin once), forces a
   * change at next sign in, and clears the recorded session. Role, active and
   * pending state are untouched — this is recovery, not a status change.
   *
   * ponytail: sessions live in the device's web storage, so the DB-side
   * session clear only shows up as expired diagnostics; a signed-in session
   * on another device dies with its own timeout (≤ the org auto-logout).
   * Killing it server-side needs a per-user session-epoch column.
   */
  async resetUserPasscode(
    id: string,
  ): Promise<{ clinician: Clinician; tempPasscode: string }> {
    const admin = await this.requireAdmin();
    if (id === admin.id) {
      throw new ValidationError('Use Profile → Change passcode to change your own passcode');
    }
    const db = await getDB();
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM clinicians WHERE id = $1',
      [id],
    );
    if (!rows.length) throw new NotFoundError(`User not found: ${id}`);

    // randomToken's alphabet has no I/O/0/1; regenerate in the rare case the
    // draw missed letters or digits entirely.
    let tempPasscode = randomToken(10);
    while (!/[A-Z]/.test(tempPasscode) || !/[0-9]/.test(tempPasscode)) {
      tempPasscode = randomToken(10);
    }
    const passcodeHash = await hashPasscode(tempPasscode);

    await db.execute(
      `UPDATE clinicians
          SET passcode_hash = $1,
              must_change_passcode = 1,
              passcode_changed_at = $2,
              session_expires_at = NULL
        WHERE id = $3`,
      [passcodeHash, Date.now(), id],
    );

    const { auditService } = await import('@/lib/services/audit-service');
    void auditService.record('admin.passcode_reset', {
      entityType: 'clinician',
      entityId: id,
      detail: rows[0].username as string,
    });

    return {
      clinician: rowToClinician((await this.getClinicianRow(id))!),
      tempPasscode,
    };
  }

  // ---------- invitations ----------

  async createInvitation(input: InvitationCreate): Promise<Invitation> {
    const admin = await this.requireAdmin();
    const validated = invitationCreateSchema.parse(input);

    if (validated.kind === 'precreated' && !validated.tempPasscode) {
      throw new ValidationError('A temporary passcode is required for precreated accounts');
    }

    await this.assertUsernameAvailable(validated.username);

    const id = uuidv4();
    const token = randomToken(8);
    // The code's only persisted form is a deterministic fingerprint: it
    // travels to the invitee out-of-band, and a database reader learns
    // nothing redeemable. (Legacy rows kept the plaintext token plus a
    // salted PBKDF2 hash that could not be looked up; resolveInvitation
    // still matches those by the plaintext column for one release cycle.)
    // The token column (UNIQUE) carries the same fingerprint so no readable
    // code is written at all.
    const tokenFingerprint = await sha256Hex(token);
    const nowMs = Date.now();
    const expiresAt = nowMs + validated.ttlDays * 24 * 60 * 60 * 1000;
    const mustChange = validated.kind === 'precreated';

    const db = await getDB();
    await db.execute(
      `INSERT INTO invitations
         (id, token, token_hash, kind, username, display_name, role,
          must_change_passcode, invited_by,
          created_at, expires_at, accepted_at, accepted_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULL, NULL)`,
      [
        id,
        tokenFingerprint,
        tokenFingerprint,
        validated.kind,
        validated.username,
        validated.displayName,
        validated.role,
        mustChange ? 1 : 0,
        admin.id,
        nowMs,
        expiresAt,
      ],
    );

    const { auditService } = await import('@/lib/services/audit-service');
    void auditService.record('admin.invitation_created', {
      entityType: 'invitation',
      entityId: id,
      detail: `${validated.username} (${validated.role}, ${validated.kind})`,
    });

    // `precreated`: the account exists from this moment — the invitee signs in
    // with the temp passcode and the dashboard's must-change gate forces a new
    // one. The invitation is accepted on the spot so its code can't also be
    // redeemed at /signup (the username is taken either way).
    let acceptedAt: Date | null = null;
    let acceptedBy: string | null = null;
    if (validated.kind === 'precreated') {
      acceptedBy = await this.createClinicianRow({
        username: validated.username,
        passcode: validated.tempPasscode!,
        displayName: validated.displayName,
        role: validated.role,
        mustChangePasscode: true,
      });
      await this.markInvitationAccepted(token, acceptedBy);
      acceptedAt = new Date(nowMs);
      const { auditService } = await import('@/lib/services/audit-service');
      void auditService.record('admin.user_created', {
        entityType: 'clinician',
        entityId: acceptedBy,
        detail: `${validated.username} (${validated.role}, pre-created invite)`,
      });
    }

    return {
      id,
      token,
      kind: validated.kind,
      username: validated.username,
      displayName: validated.displayName,
      role: validated.role,
      mustChangePasscode: mustChange,
      invitedBy: admin.id,
      createdAt: new Date(nowMs),
      expiresAt: new Date(expiresAt),
      acceptedAt,
      acceptedBy,
    };
  }

  async resolveInvitation(token: string): Promise<Invitation> {
    if (Date.now() < this.inviteBlockedUntil) {
      const secs = Math.ceil((this.inviteBlockedUntil - Date.now()) / 1000);
      throw new PermissionDeniedError(`Too many invalid codes. Try again in ${secs}s.`);
    }
    const db = await getDB();
    // Token is stored uppercase-normalised; new rows carry the fingerprint
    // of it, legacy rows the plaintext (matched by the fallback below).
    const normalised = token.trim().toUpperCase();
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM invitations WHERE token_hash = $1 OR token = $2',
      [await sha256Hex(normalised), normalised],
    );
    if (!rows.length) {
      this.registerFailedInvite();
      throw new NotFoundError('Invite code not found');
    }
    const inv = rowToInvitation(rows[0]);

    if (inv.acceptedAt) {
      this.registerFailedInvite();
      throw new AlreadyExistsError('This invite code has already been used');
    }
    if (Date.now() > inv.expiresAt.getTime()) {
      this.registerFailedInvite();
      throw new SessionExpiredError('This invite code has expired');
    }
    this.failedInvites = 0;
    this.inviteBlockedUntil = 0;
    return inv;
  }

  async acceptInvitation(input: InvitationAccept): Promise<Clinician> {
    const validated = invitationAcceptSchema.parse(input);
    const invitation = await this.resolveInvitation(validated.token);

    // The invitation reserves a username; if the user changed it on the form,
    // require it to still be available and not collide with another reservation.
    if (validated.username !== invitation.username) {
      await this.assertUsernameAvailable(validated.username);
    }

    const settings = await this.getSettings();
    const id = uuidv4();
    const nowMs = Date.now();
    const passcodeHash = await hashPasscode(validated.passcode);
    const preferencesJson = JSON.stringify({
      theme: 'system',
      defaultBodyPart: null,
      autoCompressPhotos: false,
      showDeletedPhotos: false,
    });

    const db = await getDB();
    await db.execute(
      `INSERT INTO clinicians
         (id, username, passcode_hash, display_name, role, is_active,
          must_change_passcode, preferences, created_at, last_login_at,
          session_expires_at, passcode_changed_at)
       VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8, $8, $9, NULL)`,
      [
        id,
        validated.username,
        passcodeHash,
        validated.displayName,
        invitation.role,
        invitation.mustChangePasscode ? 1 : 0,
        preferencesJson,
        nowMs,
        nowMs + settings.sessionTimeoutMs,
      ],
    );

    await this.markInvitationAccepted(validated.token, id);
    await this.startSession(id, settings.sessionTimeoutMs);

    // Pre-auth event, attributed to the accepting account itself.
    const { auditService } = await import('@/lib/services/audit-service');
    void auditService.record('auth.signup', {
      entityType: 'clinician',
      entityId: id,
      clinicianId: id,
      clinicianName: validated.displayName,
      detail: `${validated.username} (invite accepted)`,
    });

    return (await this.getClinicianById(id))!;
  }

  async revokeInvitation(id: string): Promise<void> {
    await this.requireAdmin();
    const db = await getDB();
    const rows = await db.select<{ username: string }[]>(
      'SELECT username FROM invitations WHERE id = $1',
      [id],
    );
    await db.execute('DELETE FROM invitations WHERE id = $1', [id]);
    const { auditService } = await import('@/lib/services/audit-service');
    void auditService.record('admin.invitation_revoked', {
      entityType: 'invitation',
      entityId: id,
      detail: rows[0]?.username ?? id,
    });
  }

  async listInvitations(): Promise<Invitation[]> {
    await this.requireAdmin();
    const db = await getDB();
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM invitations ORDER BY created_at DESC',
    );
    return rows.map(rowToInvitation);
  }

  // ---------- dev / bootstrapping ----------

  async countUsers(): Promise<number> {
    const db = await getDB();
    const rows = await db.select<{ count: number }[]>(
      'SELECT COUNT(*) as count FROM clinicians',
    );
    return rows[0]?.count ?? 0;
  }

  /**
   * Env-driven bootstrap.
   *
   * If CAMOG_BOOTSTRAP_ADMIN_USERNAME and CAMOG_BOOTSTRAP_ADMIN_PASSCODE are set
   * (via a local, gitignored .env), and zero clinicians exist, create the first
   * admin from those credentials. Idempotent — no-op once any user exists, or
   * if the env vars aren't set.
   *
   * Dev-only: refuses in production builds. NEXT_PUBLIC_ vars are inlined from
   * .env at build time, so a prod build with .env present would otherwise bake
   * a shared known passcode into the shipped bundle and auto-create that
   * account on first run of every install.
   *
   * Designed to run on DB open so a fresh dev DB always has a working login
   * without a UI button. Passcode is hashed with the same PBKDF2 as every other
   * account; nothing plaintext is stored.
   */
  async bootstrapFromEnv(): Promise<void> {
    if (process.env.NODE_ENV === 'production') return; // dev-only bootstrap
    const username = process.env.NEXT_PUBLIC_CAMOG_BOOTSTRAP_ADMIN_USERNAME;
    const passcode = process.env.NEXT_PUBLIC_CAMOG_BOOTSTRAP_ADMIN_PASSCODE;
    if (!username || !passcode) return; // bootstrap disabled — no-op

    const count = await this.countUsers();
    if (count > 0) return; // already bootstrapped

    const displayName =
      process.env.NEXT_PUBLIC_CAMOG_BOOTSTRAP_ADMIN_DISPLAY_NAME || 'Administrator';

    await this.createClinicianRow({
      username,
      passcode,
      displayName,
      role: 'admin',
      mustChangePasscode: false,
    });
    console.info(`[bootstrap] created admin "${username}" from env`);
  }

  /**
   * Dev-only seed. Prefers env credentials (CAMOG_BOOTSTRAP_ADMIN_*) so a team
   * can share a known dev login; falls back to admin/devpass123. Refuses if any
   * user already exists, and refuses outright in production builds. For a fresh
   * start, call resetApp first.
   */
  async seedDevAdmin(): Promise<{ username: string; passcode: string }> {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Dev seed is disabled in production builds');
    }

    const count = await this.countUsers();
    if (count > 0) {
      throw new AlreadyExistsError('Users already exist; dev seed refused');
    }

    const username = process.env.NEXT_PUBLIC_CAMOG_BOOTSTRAP_ADMIN_USERNAME || 'admin';
    const passcode = process.env.NEXT_PUBLIC_CAMOG_BOOTSTRAP_ADMIN_PASSCODE || 'devpass123';
    const displayName =
      process.env.NEXT_PUBLIC_CAMOG_BOOTSTRAP_ADMIN_DISPLAY_NAME || 'Dev Admin';

    await this.createClinicianRow({
      username,
      passcode,
      displayName,
      role: 'admin',
      // In dev, force a passcode change unless the env explicitly opts out.
      mustChangePasscode:
        process.env.NEXT_PUBLIC_CAMOG_BOOTSTRAP_ADMIN_MUST_CHANGE !== 'false',
    });
    return { username, passcode };
  }

  /**
   * Inserts a clinician row with a PBKDF2-hashed passcode and returns its id.
   * Shared by the env bootstrap, the dev seed, registration, invitation
   * acceptance, and precreated-invitation creation.
   */
  private async createClinicianRow(input: {
    username: string;
    passcode: string;
    displayName: string;
    role: ClinicianRole;
    mustChangePasscode: boolean;
  }): Promise<string> {
    const id = uuidv4();
    const nowMs = Date.now();
    const passcodeHash = await hashPasscode(input.passcode);
    const preferencesJson = JSON.stringify({
      theme: 'system',
      defaultBodyPart: null,
      autoCompressPhotos: false,
      showDeletedPhotos: false,
    });
    const db = await getDB();
    await db.execute(
      `INSERT INTO clinicians
         (id, username, passcode_hash, display_name, role, is_active,
          must_change_passcode, preferences, created_at, last_login_at,
          session_expires_at, passcode_changed_at)
       VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8, NULL, NULL, NULL)`,
      [
        id,
        input.username,
        passcodeHash,
        input.displayName,
        input.role,
        input.mustChangePasscode ? 1 : 0,
        preferencesJson,
        nowMs,
      ],
    );
    return id;
  }

  // ---------- internal helpers ----------

  private async startSession(
    clinicianId: string,
    timeoutMs: number,
    remember = false,
  ): Promise<void> {
    const expiresAt = expiryFromTimeout(timeoutMs);
    writeSession({ clinicianId, expiresAt, remember });
    const db = await getDB();
    await db.execute(
      'UPDATE clinicians SET session_expires_at = $1 WHERE id = $2',
      [expiresAt, clinicianId],
    );
  }

  private async getClinicianRow(id: string): Promise<Record<string, unknown> | null> {
    const db = await getDB();
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM clinicians WHERE id = $1',
      [id],
    );
    return rows.length ? rows[0] : null;
  }

  private async getClinicianById(id: string): Promise<Clinician | null> {
    const row = await this.getClinicianRow(id);
    return row ? rowToClinician(row) : null;
  }

  private async assertUsernameAvailable(username: string): Promise<void> {
    const db = await getDB();
    const clinicians = await db.select<{ id: string }[]>(
      'SELECT id FROM clinicians WHERE username = $1',
      [username],
    );
    if (clinicians.length) {
      throw new AlreadyExistsError(`Username "${username}" is already taken`);
    }
    const invitations = await db.select<{ id: string }[]>(
      `SELECT id FROM invitations
        WHERE username = $1 AND accepted_at IS NULL AND expires_at > $2`,
      [username, Date.now()],
    );
    if (invitations.length) {
      throw new AlreadyExistsError(`Username "${username}" is reserved by a pending invite`);
    }
  }

  private async markInvitationAccepted(token: string, clinicianId: string): Promise<void> {
    const db = await getDB();
    const nowMs = Date.now();
    // Fingerprint first (rows created by this build); the plaintext column
    // keeps legacy pending invites redeemable across the upgrade.
    await db.execute(
      `UPDATE invitations
         SET accepted_at = $1, accepted_by = $2
       WHERE token_hash = $3 OR token = $4`,
      [nowMs, clinicianId, await sha256Hex(token.trim().toUpperCase()), token.trim().toUpperCase()],
    );
  }
}

// Export singleton instance
export const authService = new AuthService();
