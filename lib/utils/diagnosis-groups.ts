/**
 * Diagnoses-tab grouping — pure helpers, deliberately dependency-free so
 * scripts/self-check-diagnosis-groups.mjs can import and pin them directly.
 */

/** A group heading: the recorded label plus its photos, newest capture first. */
export interface DiagnosisGroup<T> {
  diagnosis: string;
  photos: T[];
}

/** Structural minimum the grouper needs (PhotoWithPatient satisfies it). */
export interface DiagnosisPhotoLike {
  diagnosis: string | null;
  capturedAt: Date;
}

/** Tiles a group shows before "Show all" expands it — keeps a broad tab
 *  from flooding the screen (the include-picker narrows whole groups). */
export const DIAGNOSIS_GROUP_CAP = 8;

/**
 * Group photos by their recorded diagnosis label. Unlabelled photos are out
 * of scope for this tab and drop here. Grouping is by the exact recorded
 * string — the label is the clinician's record, so silently merging
 * look-alikes would rewrite it; groups sort case-insensitively
 * alphabetically, photos within a group newest-first.
 */
export function groupByDiagnosis<T extends DiagnosisPhotoLike>(
  photos: T[],
): DiagnosisGroup<T>[] {
  const byLabel = new Map<string, T[]>();
  for (const photo of photos) {
    const diagnosis = photo.diagnosis?.trim();
    if (!diagnosis) continue;
    const bucket = byLabel.get(diagnosis);
    if (bucket) bucket.push(photo);
    else byLabel.set(diagnosis, [photo]);
  }
  return [...byLabel.entries()]
    .map(([diagnosis, groupPhotos]) => ({
      diagnosis,
      photos: groupPhotos.sort(
        (a, b) => b.capturedAt.getTime() - a.capturedAt.getTime(),
      ),
    }))
    .sort((a, b) =>
      a.diagnosis.toLowerCase().localeCompare(b.diagnosis.toLowerCase()),
    );
}
