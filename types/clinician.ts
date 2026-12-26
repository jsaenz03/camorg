import { BodyPart } from './body-part';
import type { PhotoSort } from '@/lib/photo/photo-sort';

/**
 * User role. Admin can manage users, invitations, and app settings.
 * Clinician can capture and view photos.
 */
export type ClinicianRole = 'admin' | 'clinician';

/** Where the primary navigation lives. */
export type NavLayout = 'left' | 'right' | 'top';

/** Interface scale bounds and step (%): shared by the Settings slider and
 *  the preference sanitiser in auth-service. */
export const UI_SCALE_MIN = 80;
export const UI_SCALE_MAX = 130;
export const UI_SCALE_STEP = 5;

/**
 * Represents authenticated user who captures and manages photos.
 *
 * Note: `passcodeHash` is intentionally omitted from this interface — it must
 * never be returned to the UI. The service layer strips it before returning.
 */
export interface Clinician {
  id: string; // UUID v4, primary key
  username: string; // Unique username
  displayName: string; // Full name for display
  role: ClinicianRole;

  // Status
  isActive: boolean;
  /** Signed up via public signup; cannot log in until an admin approves. */
  isPending: boolean;
  mustChangePasscode: boolean;

  // Preferences
  preferences: {
    theme: 'light' | 'dark' | 'system';
    defaultBodyPart: BodyPart | null;
    autoCompressPhotos: boolean;
    showDeletedPhotos: boolean;
    /** Personal auto-logout: null = organisation default, 0 = never. */
    autoLogoutTimeoutMs: number | null;
    /** Navigation chrome: sidebar pinned left/right, or tabs along the top. */
    navLayout: NavLayout;
    /** Interface scale as a percentage (80–130); 100 is the default. */
    uiScale: number;
    /** Patients list layout: card grid or data table. */
    patientsView: 'grid' | 'table';
    /** Patient photos layout: bento grid or the big-thumbnail carousel. */
    photosView: 'bento' | 'carousel';
    /** Carousel view: one row per month instead of one continuous strip. */
    photosGroupByMonth: boolean;
    /** Gallery order (bento + carousel rows): the toolbar's Sort control. */
    photosSort: PhotoSort;
    /** Diagnoses tab layout: grouped tile grid or the big-thumbnail carousel. */
    diagnosesView: 'grid' | 'carousel';
    /** Diagnoses carousel: gallery order — the same Sort control as the
     *  photos pages (photo-sort governs browsing only). */
    diagnosesSort: PhotoSort;
    /** Diagnoses tab: which recorded diagnosis labels to include;
     *  null = all of them (never narrowed). Entries whose label was retyped
     *  match nothing and are simply ignored. */
    diagnosesTabSelection: string[] | null;
    /** Ordered dashboard widget ids; null = the default layout. Unknown ids
     *  (from a newer app version) are kept but ignored at render time. */
    dashboardWidgets: string[] | null;
  };

  // Timestamps
  createdAt: Date;
  lastLoginAt: Date | null;
  passcodeChangedAt: Date | null;

  // Session (only populated for the currently-authenticated clinician)
  sessionExpiresAt: Date | null;
}

/**
 * Internal row shape — includes the hash. Never leak this to the UI.
 */
export interface ClinicianRow extends Omit<Clinician, 'preferences'> {
  passcodeHash: string;
  preferencesJson: string;
}
