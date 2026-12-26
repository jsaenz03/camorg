/**
 * Patient-identity redaction for cross-patient views: initials instead of
 * the full name. Dependency-free (self-checked).
 */

/**
 * "Jane Citizen" → "JC"; a mononym keeps its first letter ("Ahmed" → "A");
 * blank/unknown → "?". First letter of each of the first two words —
 * enough to tell same-diagnosis tiles apart, nothing more.
 */
export function patientInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const letters = words
    .slice(0, 2)
    .map((w) => [...w][0]?.toUpperCase() ?? '');
  const joined = letters.join('');
  return joined || '?';
}

/**
 * Whole years lived ("3 Mar 1958" → 68 on/after 3 Mar 2026), for the
 * redacted identity chip ("JC · 68") in the photo detail header. Null when
 * the DOB is in the future — an impossible age is never shown.
 */
export function patientAgeYears(dob: Date, now: Date = new Date()): number | null {
  if (dob.getTime() > now.getTime()) return null;
  let age = now.getFullYear() - dob.getFullYear();
  const beforeBirthday =
    now.getMonth() < dob.getMonth() ||
    (now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate());
  if (beforeBirthday) age -= 1;
  return Math.max(0, age);
}
