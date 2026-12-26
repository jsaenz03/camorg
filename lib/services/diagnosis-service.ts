/**
 * Diagnosis Preset Service (Tauri SQLite)
 *
 * Per-clinician labelling vocabulary for the photo diagnosis field: a
 * starter set seeded on first use, click-to-apply from the field's picker.
 * Every method scopes to clinicianId — lists are never shared between
 * clinicians. Presets are configuration, not clinical data: removing one
 * leaves the text recorded on any photo untouched.
 */

import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';
import type { DiagnosisPreset } from '@/types/diagnosis-preset';
import { diagnosisPresetCreateSchema } from '@/lib/validators/schemas';
import { getDB } from '@/lib/db/database';
import { NotFoundError, ValidationError } from '@/lib/validators/errors';
import { ensureWritable } from '@/lib/licence/guard';
import { STARTER_DIAGNOSES, STARTER_NAMESPACE } from '@/lib/utils/diagnosis-starters';

/** Stable row id for a starter preset: the same slug always produces the
 *  same id for a clinician, so seeding is idempotent even when two
 *  first-lists race (the duplicate insert loses to OR REPLACE). */
function starterId(clinicianId: string, slug: string): string {
  return uuidv5(`${clinicianId}:${slug}`, STARTER_NAMESPACE);
}

function rowToPreset(row: Record<string, unknown>): DiagnosisPreset {
  return {
    id: row.id as string,
    name: row.name as string,
    createdAt: new Date(row.created_at as number),
  };
}

export class DiagnosisPresetService {
  /** Seed the starter set for a clinician who has never had any preset
   *  (count includes soft-deleted rows, so a deliberately emptied list is
   *  never silently undone). */
  private async ensureSeeded(clinicianId: string): Promise<void> {
    const db = await getDB();
    const rows = await db.select<{ cnt: number }[]>(
      'SELECT COUNT(*) AS cnt FROM diagnosis_presets WHERE clinician_id = $1',
      [clinicianId],
    );
    if ((rows[0]?.cnt ?? 0) > 0) return;
    await this.insertStarters(db, clinicianId);
  }

  /** Each starter gets a distinct increasing timestamp so the seeded list
   *  keeps its curated order (the picker numbers the first nine). */
  private async insertStarters(
    db: Awaited<ReturnType<typeof getDB>>,
    clinicianId: string,
  ): Promise<void> {
    const nowMs = Date.now();
    for (let i = 0; i < STARTER_DIAGNOSES.length; i++) {
      const starter = STARTER_DIAGNOSES[i];
      await db.execute(
        `INSERT OR REPLACE INTO diagnosis_presets
           (id, clinician_id, name, is_deleted, created_at)
         VALUES ($1, $2, $3, 0, $4)`,
        [starterId(clinicianId, starter.slug), clinicianId, starter.name, nowMs + i],
      );
    }
  }

  async listPresets(clinicianId: string): Promise<DiagnosisPreset[]> {
    // First-list seeding. A read-only licence can't write — seeding is
    // skipped and the picker falls back to the starter set client-side.
    try {
      await ensureWritable();
      await this.ensureSeeded(clinicianId);
    } catch {
      // Seeding is best-effort; listing always proceeds.
    }
    const db = await getDB();
    const rows = await db.select<Record<string, unknown>[]>(
      `SELECT * FROM diagnosis_presets
        WHERE clinician_id = $1 AND is_deleted = 0
        ORDER BY created_at ASC, name COLLATE NOCASE ASC`,
      [clinicianId],
    );
    return rows.map(rowToPreset);
  }

  /** Adds a label to the list. Idempotent on case-insensitive duplicates:
   *  the existing row comes back instead of an error. */
  async addPreset(clinicianId: string, name: string): Promise<DiagnosisPreset> {
    await ensureWritable();
    // The schema is an object ({ name }) — hand it one, or zod rejects the
    // bare string before the SQL ever runs.
    const validated = diagnosisPresetCreateSchema.parse({ name });
    const db = await getDB();
    const nowMs = Date.now();
    try {
      await db.execute(
        `INSERT INTO diagnosis_presets
           (id, clinician_id, name, is_deleted, created_at)
         VALUES ($1, $2, $3, 0, $4)`,
        [uuidv4(), clinicianId, validated.name, nowMs],
      );
    } catch (err) {
      if (!(err instanceof Error && /UNIQUE/i.test(err.message))) {
        throw err instanceof Error ? err : new ValidationError(String(err));
      }
      const existing = await db.select<Record<string, unknown>[]>(
        `SELECT * FROM diagnosis_presets
          WHERE clinician_id = $1 AND name = $2 COLLATE NOCASE AND is_deleted = 0`,
        [clinicianId, validated.name],
      );
      if (existing.length) return rowToPreset(existing[0]);
      throw err;
    }
    const rows = await db.select<Record<string, unknown>[]>(
      'SELECT * FROM diagnosis_presets WHERE clinician_id = $1 AND name = $2 COLLATE NOCASE AND is_deleted = 0',
      [clinicianId, validated.name],
    );
    return rowToPreset(rows[0]);
  }

  async deletePreset(clinicianId: string, id: string): Promise<void> {
    await ensureWritable();
    const db = await getDB();
    const result = await db.execute(
      'UPDATE diagnosis_presets SET is_deleted = 1 WHERE id = $1 AND clinician_id = $2 AND is_deleted = 0',
      [id, clinicianId],
    );
    if (result.rowsAffected === 0) {
      throw new NotFoundError(`Diagnosis preset not found: ${id}`);
    }
  }

  /** Re-insert the starter set (Settings → Templates → Diagnosis templates).
   *  Idempotent: the deterministic starter ids mean removed starters come
   *  back and untouched ones keep their rows; custom presets are never
   *  touched. */
  async restoreStarters(clinicianId: string): Promise<void> {
    await ensureWritable();
    const db = await getDB();
    await this.insertStarters(db, clinicianId);
  }
}

// Export singleton instance
export const diagnosisPresetService = new DiagnosisPresetService();
