-- Clinician-authored diagnosis labels (migration 030).
--
-- photos.diagnosis: the clinician's own free-text label recorded in the
-- photo detail dialog ("Diagnosis" field). Camog stores and displays it
-- verbatim — it never suggests, generates or verifies a diagnosis — so the
-- column stays plain record data. Photos sharing a label group together on
-- the Diagnoses tab.
ALTER TABLE photos ADD COLUMN diagnosis TEXT;

CREATE INDEX IF NOT EXISTS idx_photos_diagnosis
  ON photos(diagnosis) WHERE is_deleted = 0 AND diagnosis IS NOT NULL;

-- Per-clinician preset picklist for the diagnosis field, seeded with a
-- starter set on first use (same pattern as note_templates). Soft delete so
-- a deliberately emptied list is never silently re-seeded.
CREATE TABLE IF NOT EXISTS diagnosis_presets (
  id TEXT PRIMARY KEY,
  clinician_id TEXT NOT NULL,
  name TEXT NOT NULL,
  is_deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- A label appears once in a clinician's list; rows soft-deleted are exempt
-- so re-adding a removed starter inserts a fresh row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_diagnosis_presets_name
  ON diagnosis_presets(clinician_id, name COLLATE NOCASE)
  WHERE is_deleted = 0;

CREATE INDEX IF NOT EXISTS idx_diagnosis_presets_clinician
  ON diagnosis_presets(clinician_id, is_deleted, created_at);
