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
