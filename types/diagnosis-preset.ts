/**
 * One entry in a clinician's diagnosis preset picklist (photo detail →
 * Diagnosis → Presets). Per-clinician configuration — a labelling
 * vocabulary, not clinical data; the photo's recorded diagnosis keeps its
 * text even after the preset is removed.
 */
export interface DiagnosisPreset {
  id: string;
  name: string;
  createdAt: Date;
}
