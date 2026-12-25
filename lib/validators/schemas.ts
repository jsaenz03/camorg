import { z } from 'zod';
import { BodyPart } from '@/types/body-part';
import type { ClinicianRole } from '@/types/clinician';

const lateralitySchema = z.enum(['left', 'right']).nullable();

const passcodeRules = z
  .string()
  .min(8, 'Passcode must be at least 8 characters')
  .max(100, 'Passcode must be 100 characters or less')
  .regex(/[a-zA-Z]/, 'Passcode must contain at least one letter')
  .regex(/[0-9]/, 'Passcode must contain at least one number');

/**
 * PhotoRecord validation schemas
 */
export const photoRecordCreateSchema = z.object({
  patientId: z.string().uuid('Invalid patient ID'),
  imageBlob: z.instanceof(Blob).refine(
    (blob) => blob.size > 0 && blob.size <= 20 * 1024 * 1024,
    { message: 'Photo must be between 0 and 20MB' }
  ),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/heic', 'image/webp'], {
    message: 'Invalid image format. Supported: JPEG, PNG, HEIC, WebP',
  }),
  // Body part is optional at save time: a photo captured without one gets it
  // from the photo it is later linked to (resolveLinkInheritance).
  bodyPart: z.nativeEnum(BodyPart, {
    message: 'Please select a body part',
  }).nullish(),
  laterality: lateralitySchema.optional(),
  subpart: z.string().max(100, 'Subpart must be 100 characters or less').optional().nullable(),
  clinicalNotes: z.string().max(2000, 'Clinical notes must be 2000 characters or less').optional().nullable(),
  // Lesion series at creation — review follow-ups join the original's series.
  lesionGroup: z.string().max(100, 'Series name must be 100 characters or less').optional().nullable(),
  // Body-map X mark: normalized 0..1 within 'pinSpace' ('body' | 'part');
  // 'pinView' records which face (front/back) was marked — palm vs back of hand.
  pinX: z.number().min(0).max(1).optional().nullable(),
  pinY: z.number().min(0).max(1).optional().nullable(),
  pinSpace: z.enum(['body', 'part']).optional().nullable(),
  pinView: z.enum(['front', 'back']).optional().nullable(),
  // Source file name for imports (dedupe key + provenance); captures omit it.
  originalFileName: z.string().max(255, 'File name must be 255 characters or less').optional(),
  capturedAt: z.date().refine((d) => d.getTime() <= Date.now(), 'Capture date cannot be in the future'),
});

export const photoRecordUpdateSchema = z.object({
  bodyPart: z.nativeEnum(BodyPart, {
    message: 'Invalid body part',
  }).nullish(),
  laterality: lateralitySchema.optional(),
  subpart: z.string().max(100, 'Subpart must be 100 characters or less').optional().nullable(),
  clinicalNotes: z.string().max(2000, 'Clinical notes must be 2000 characters or less').optional().nullable(),
  lesionGroup: z.string().max(100, 'Series name must be 100 characters or less').optional().nullable(),
  // Clinician-authored diagnosis label — the clinician's own record, never
  // app-suggested. Absent = untouched, null = cleared.
  diagnosis: z.string().trim().max(120, 'Diagnosis must be 120 characters or less').optional().nullable(),
  // Day-precision local midnight from the date input; past dates allowed —
  // that's exactly how a scheduled photo review becomes overdue.
  reviewDueAt: z.date().nullable().optional(),
  // Body-map X mark: normalized 0..1 within 'pinSpace' ('body' | 'part');
  // 'pinView' records which face (front/back) was marked — palm vs back of hand.
  pinX: z.number().min(0).max(1).optional().nullable(),
  pinY: z.number().min(0).max(1).optional().nullable(),
  pinSpace: z.enum(['body', 'part']).optional().nullable(),
  pinView: z.enum(['front', 'back']).optional().nullable(),
  // Back-dating a saved photo (e.g. an import whose file mtime was today).
  // Same never-in-the-future rule as creation.
  capturedAt: z.date().refine((d) => d.getTime() <= Date.now(), 'Capture date cannot be in the future').optional(),
});

export type PhotoRecordCreate = z.infer<typeof photoRecordCreateSchema>;
export type PhotoRecordUpdate = z.infer<typeof photoRecordUpdateSchema>;

/**
 * Patient validation schemas
 */
const dateOfBirthSchema = z
  .date('Enter a valid date of birth')
  .refine((d) => d.getTime() <= Date.now(), 'Date of birth cannot be in the future')
  .refine((d) => d.getTime() >= new Date('1900-01-01').getTime(), 'Date of birth looks too far in the past')
  .nullable();

/** Photo-consent block on patient updates. givenAt null = no consent recorded. */
export const consentSchema = z.object({
  givenAt: z.date().nullable(),
  scope: z.enum(['care', 'education', 'research']).nullable(),
  // Expiry may legitimately be in the past: an expired consent is a state
  // the UI surfaces (badge + capture warning), not an invalid one —
  // requiring a future date blocked saving unrelated edits to a patient
  // whose consent had lapsed.
  expiresAt: z.date().nullable(),
}).refine(
  (c) => c.givenAt === null || c.scope !== null,
  { message: 'Choose a consent scope', path: ['scope'] },
);

export type ConsentInput = z.infer<typeof consentSchema>;

/** Review scheduling block on patient updates. dueAt null = no review set. */
export const reviewScheduleSchema = z.object({
  // Past dates are legitimate: an overdue review is a state the UI alerts
  // on, not an invalid one (same reasoning as consent expiry).
  dueAt: z.date().nullable(),
});

export type ReviewScheduleInput = z.infer<typeof reviewScheduleSchema>;

/** Optional patient email ('' allowed — contact details are never required).
 *  Only used to prefill the recipient on report email drafts. */
const optionalEmailSchema = z
  .string()
  .trim()
  .max(254, 'Email must be 254 characters or less')
  .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid email address');

export const patientCreateSchema = z.object({
  name: z.string().min(1, 'Patient name is required').max(100, 'Patient name must be 100 characters or less').trim(),
  dateOfBirth: dateOfBirthSchema.optional(), // optional: DOB is never required
  email: optionalEmailSchema.optional(), // optional: contact details are never required
});

export const patientUpdateSchema = z.object({
  name: z.string().min(1, 'Patient name is required').max(100, 'Patient name must be 100 characters or less').trim(),
  // Explicit, no .default(): an omitted dateOfBirth must fail validation
  // rather than silently clear the stored DOB. Callers pass null to clear.
  dateOfBirth: dateOfBirthSchema,
  // Same rule: an omitted email must fail rather than silently clear.
  // Callers pass '' to clear.
  email: optionalEmailSchema,
  consent: consentSchema,
  review: reviewScheduleSchema,
});

export type PatientCreate = z.infer<typeof patientCreateSchema>;
export type PatientUpdate = z.infer<typeof patientUpdateSchema>;

/**
 * Clinician validation schemas
 */
export const clinicianRegisterSchema = z
  .object({
    username: z
      .string()
      .min(3, 'Username must be at least 3 characters')
      .max(50, 'Username must be 50 characters or less')
      .trim()
      .toLowerCase(),
    passcode: passcodeRules,
    confirmPasscode: z.string().min(1, 'Please confirm your passcode'),
    displayName: z
      .string()
      .min(1, 'Display name is required')
      .max(100, 'Display name must be 100 characters or less')
      .trim(),
    inviteToken: z.string().trim().optional(),
  })
  .refine((d) => d.passcode === d.confirmPasscode, {
    message: 'Passcodes do not match',
    path: ['confirmPasscode'],
  });

export const clinicianLoginSchema = z.object({
  username: z
    .string()
    .min(1, 'Username is required')
    .max(50, 'Username must be 50 characters or less')
    .trim()
    .toLowerCase(),
  passcode: z.string().min(1, 'Passcode is required'),
  /** Keep me signed in: persist the session across app restarts. */
  rememberMe: z.boolean().optional(),
  /** Remember sign-in details: prefill username + passcode on this device. */
  rememberLogin: z.boolean().optional(),
});

export const changePasscodeSchema = z
  .object({
    currentPasscode: z.string().min(1, 'Current passcode is required'),
    newPasscode: passcodeRules,
    confirmPasscode: z.string().min(1, 'Please confirm your new passcode'),
  })
  .refine((d) => d.newPasscode === d.confirmPasscode, {
    message: 'Passcodes do not match',
    path: ['confirmPasscode'],
  });

export const invitationCreateSchema = z.object({
  kind: z.enum(['token', 'precreated']),
  username: z
    .string()
    .min(3, 'Username must be at least 3 characters')
    .max(50, 'Username must be 50 characters or less')
    .trim()
    .toLowerCase(),
  displayName: z
    .string()
    .min(1, 'Display name is required')
    .max(100, 'Display name must be 100 characters or less')
    .trim(),
  role: z.enum(['admin', 'clinician']),
  tempPasscode: passcodeRules.optional(),
  ttlDays: z.number().int().min(1).max(90),
});

export const invitationAcceptSchema = z
  .object({
    token: z.string().min(1, 'Invite code is required').trim(),
    username: z
      .string()
      .min(3, 'Username must be at least 3 characters')
      .max(50, 'Username must be 50 characters or less')
      .trim()
      .toLowerCase(),
    displayName: z
      .string()
      .min(1, 'Display name is required')
      .max(100, 'Display name must be 100 characters or less')
      .trim(),
    passcode: passcodeRules,
    confirmPasscode: z.string().min(1, 'Please confirm your passcode'),
  })
  .refine((d) => d.passcode === d.confirmPasscode, {
    message: 'Passcodes do not match',
    path: ['confirmPasscode'],
  });

/** Brand colour: `#rgb` / `#rrggbb` hex, normalised to lowercase `#rrggbb`. */
export const hexColourSchema = z
  .string()
  .regex(/^#?[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/, 'Enter a hex colour like #007b82')
  .transform((v) => {
    const bare = v.replace(/^#/, '');
    return `#${(bare.length === 3 ? [...bare].map((c) => c + c).join('') : bare).toLowerCase()}`;
  });

export const settingsUpdateSchema = z.object({
  sessionTimeoutMs: z.number().int().min(60_000).max(86_400_000).optional(),
  allowPublicSignup: z.boolean().optional(),
  orgName: z.string().min(1).max(100).trim().optional(),
  /** Idle privacy lock: 0 disables, otherwise 1 min – 1 hour. */
  idleLockTimeoutMs: z.number().int().min(0).max(3_600_000).optional(),
  /** null removes the override — the built-in Camog teal stands. */
  brandPrimary: hexColourSchema.nullable().optional(),
  brandAccent: hexColourSchema.nullable().optional(),
  /** Review alert windows, in days. */
  reviewWarningDays: z.number().int().min(0).max(365).optional(),
  reviewStaleDays: z.number().int().min(7).max(730).optional(),
  /** Keep running in the system tray when the window is closed. */
  closeToTray: z.boolean().optional(),
});

/** The business logo as an inline data URL (already downscaled by the UI).
 *  Image MIME types only, capped so the settings row (read on every page
 *  load) stays light. */
export const logoDataUrlSchema = z
  .string()
  .max(600_000, 'That image is too large — try one under about 400 KB.')
  .regex(/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/, 'Not a supported image data URL')
  .nullable();

/**
 * Absolute filesystem path for the photos storage directory (local or a
 * cloud-synced folder). Drive-letter or POSIX root required — relative paths
 * would resolve differently per working directory.
 */
export const photosDirSchema = z
  .string()
  .min(1, 'Choose a folder for photo storage')
  .max(1024)
  .refine(
    (p) => p.startsWith('/') || p.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(p),
    'Enter an absolute folder path'
  );

export const setUserRoleSchema = z.object({
  role: z.enum(['admin', 'clinician'] as const satisfies ClinicianRole[]),
});

export type ClinicianRegister = z.infer<typeof clinicianRegisterSchema>;
export type ClinicianLogin = z.infer<typeof clinicianLoginSchema>;
export type ChangePasscode = z.infer<typeof changePasscodeSchema>;
export type InvitationCreate = z.infer<typeof invitationCreateSchema>;
export type InvitationAccept = z.infer<typeof invitationAcceptSchema>;
export type SettingsUpdate = z.infer<typeof settingsUpdateSchema>;
export type SetUserRole = z.infer<typeof setUserRoleSchema>;

/**
 * Note template validation schemas (per-clinician quick-text for notes)
 */
const noteShortcutSchema = z
  .string()
  .trim()
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,15}$/,
    'Use 2–16 letters, numbers, hyphens or underscores — no spaces',
  )
  .optional()
  .nullable()
  .or(z.literal(''));

export const noteTemplateCreateSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(60, 'Title must be 60 characters or less'),
  body: z
    .string()
    .trim()
    .min(1, 'Template text is required')
    .max(1000, 'Template text must be 1000 characters or less'),
  shortcut: noteShortcutSchema,
});

export const noteTemplateUpdateSchema = noteTemplateCreateSchema.partial();

export type NoteTemplateCreateInput = z.infer<typeof noteTemplateCreateSchema>;
export type NoteTemplateUpdateInput = z.infer<typeof noteTemplateUpdateSchema>;

export const diagnosisPresetCreateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Diagnosis is required')
    .max(80, 'Diagnosis must be 80 characters or less'),
});

export type DiagnosisPresetCreate = z.infer<typeof diagnosisPresetCreateSchema>;
