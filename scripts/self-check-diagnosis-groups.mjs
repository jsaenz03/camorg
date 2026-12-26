/**
 * Self-check for the diagnosis feature:
 * - lib/utils/diagnosis-groups.ts (grouping for the Diagnoses tab)
 * - lib/utils/patient-initials.ts (cross-patient redaction)
 * - lib/utils/diagnosis-starters.ts (the seeded preset vocabulary)
 * - the wiring of migration 030 (plus the reserved 029 placeholder), the
 *   preset service, the edit-photo field and the Diagnoses page.
 *
 * Run: node scripts/self-check-diagnosis-groups.mjs
 *
 * The grouper is the contract between the photo store and the tab: unlabelled
 * photos drop out, grouping is by the exact recorded label (records are never
 * silently merged), groups sort case-insensitively, and photos within a
 * group are newest-first so "recent only" shows the latest captures.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { groupByDiagnosis, DIAGNOSIS_GROUP_CAP } from '../lib/utils/diagnosis-groups.ts';
import { patientInitials, patientAgeYears } from '../lib/utils/patient-initials.ts';
import { STARTER_DIAGNOSES, STARTER_NAMESPACE } from '../lib/utils/diagnosis-starters.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

// ---------- starter set: neutral vocabulary, ordered for the 1-9 keys ----------

assert.ok(STARTER_DIAGNOSES.length >= 9, 'at least 9 starters so the 1–9 shortcuts all bind');
assert.ok(STARTER_DIAGNOSES.length < 80, 'starters stay within the schema cap');
const uniq = (xs) => new Set(xs).size === xs.length;
assert.ok(uniq(STARTER_DIAGNOSES.map((d) => d.slug)), 'starter slugs unique');
assert.ok(uniq(STARTER_DIAGNOSES.map((d) => d.name.toLowerCase())), 'starter names unique');
for (const d of STARTER_DIAGNOSES) {
  assert.match(d.slug, /^[a-z0-9-]+$/, `slug ${d.slug} is a slug`);
  assert.ok(d.name.length <= 80, `starter ${d.name} fits the preset schema cap`);
  assert.ok(d.name.trim() === d.name, `starter ${d.name} has no stray whitespace`);
}
assert.equal(typeof STARTER_NAMESPACE, 'string', 'starter namespace pinned');

// ---------- grouping ----------

const at = (h, m) => new Date(2026, 11, 20, h, m);

const photos = [
  { id: 'a', diagnosis: 'Melanocytic naevus', capturedAt: at(9, 0) },
  { id: 'b', diagnosis: 'seborrhoeic keratosis', capturedAt: at(10, 0) },
  { id: 'c', diagnosis: 'Melanocytic naevus', capturedAt: at(11, 0) },
  { id: 'd', diagnosis: 'Seborrhoeic keratosis', capturedAt: at(12, 0) },
  { id: 'e', diagnosis: null, capturedAt: at(13, 0) },
  { id: 'f', diagnosis: '', capturedAt: at(14, 0) },
  { id: 'g', diagnosis: '   ', capturedAt: at(15, 0) },
];

const groups = groupByDiagnosis(photos);

// Unlabelled photos drop out; look-alikes are NOT silently merged (the label
// is the clinician's record — 'seborrhoeic keratosis' vs 'Seborrhoeic
// keratosis' stay separate groups).
assert.equal(groups.length, 3, 'two naevus + two look-alike keratosis groups, unlabelled dropped');
assert.deepEqual(
  groups.map((g) => g.diagnosis),
  // The two keratosis spellings tie under the case-insensitive sort; the
  // stable sort keeps first-seen (insertion) order for the tie.
  ['Melanocytic naevus', 'seborrhoeic keratosis', 'Seborrhoeic keratosis'],
  'groups sort case-insensitively but keep their recorded labels',
);

// Newest capture first within a group.
assert.deepEqual(
  groups[0].photos.map((p) => p.id),
  ['c', 'a'],
  'group photos are newest-first',
);

assert.equal(DIAGNOSIS_GROUP_CAP, 8, 'group cap pinned at 8 tiles before Show all');

// ---------- initials redaction ----------

assert.equal(patientInitials('Jane Citizen'), 'JC', 'two names → both initials');
assert.equal(patientInitials('mary jane watson'), 'MJ', 'only the first two words');
assert.equal(patientInitials('Ahmed'), 'A', 'mononym → first letter');
assert.equal(patientInitials('  Jane   Citizen '), 'JC', 'extra whitespace collapsed');
assert.equal(patientInitials(''), '?', 'blank → placeholder');
assert.equal(patientInitials('   '), '?', 'whitespace-only → placeholder');

// Redacted-header age (photo detail: "JC · 68").
assert.equal(
  patientAgeYears(new Date(1958, 2, 3), new Date(2026, 11, 26)),
  68,
  'birthday already passed this year',
);
assert.equal(
  patientAgeYears(new Date(1958, 11, 30), new Date(2026, 11, 26)),
  67,
  'birthday still ahead this year',
);
assert.equal(
  patientAgeYears(new Date(1958, 11, 26), new Date(2026, 11, 26)),
  68,
  'birthday today counts as completed',
);
assert.equal(
  patientAgeYears(new Date(2026, 11, 20), new Date(2026, 11, 26)),
  0,
  'days old floors to 0',
);
assert.equal(patientAgeYears(new Date(2027, 0, 1), new Date(2026, 11, 26)), null, 'future DOB → null');

// ---------- wiring: migration, registration, service, field, page, prefs ----------

const migration = read('src-tauri/migrations/030_photo_diagnosis.sql');
for (const needle of [
  'ALTER TABLE photos ADD COLUMN diagnosis TEXT',
  'CREATE TABLE IF NOT EXISTS diagnosis_presets',
  'clinician_id TEXT NOT NULL',
  'WHERE is_deleted = 0',
]) {
  assert.ok(migration.includes(needle), `migration 030 contains: ${needle}`);
}

// Version 29 is a reserved placeholder: a reverted per-patient-folders
// experiment consumed the number on some databases, so the plugin would
// skip a real 029 there. The diagnosis migration MUST stay at 30.
const placeholder = read('src-tauri/migrations/029_placeholder.sql');
assert.ok(placeholder.includes('SELECT 1;'), 'migration 029 is the no-op placeholder');

const libRs = read('src-tauri/src/lib.rs');
assert.match(libRs, /version:\s*29[\s\S]*?029_placeholder\.sql/, 'lib.rs registers the placeholder as 29');
assert.match(libRs, /version:\s*30[\s\S]*?030_photo_diagnosis\.sql/, 'lib.rs registers migration 30');

const service = read('lib/services/diagnosis-service.ts');
for (const needle of ['listPresets', 'addPreset', 'deletePreset', 'restoreStarters', 'INSERT OR REPLACE INTO diagnosis_presets']) {
  assert.ok(service.includes(needle), `diagnosis-service exposes ${needle}`);
}
assert.equal(
  (service.match(/await ensureWritable/g) || []).length,
  4,
  'writable gate on seeding + the three management mutations (add, delete, restore starters)',
);
assert.ok(
  service.includes('is_deleted = 1'),
  'presets soft-delete so an emptied list is never re-seeded',
);

const schemas = read('lib/validators/schemas.ts');
assert.ok(
  schemas.includes('diagnosis: z.string().trim().max(120'),
  'photoRecordUpdateSchema carries the diagnosis label (trimmed, capped)',
);
assert.ok(schemas.includes('diagnosisPresetCreateSchema'), 'preset create schema exists');

const field = read('components/photo/diagnosis-field.tsx');
assert.ok(field.includes('listPresets') && field.includes('deletePreset') && field.includes('addPreset'), 'field wires the preset service');
assert.ok(field.includes('/^[1-9]$/'), 'field binds the 1–9 shortcut keys');
assert.ok(field.includes('never') && field.includes('suggests a diagnosis'), 'field copy states the no-suggestion rule');

const dialog = read('components/photo/photo-detail-dialog.tsx');
assert.ok(dialog.includes('DiagnosisField'), 'edit-photo dialog carries the diagnosis field');
assert.ok(dialog.includes('diagnosis: diagnosis?.trim() || null'), 'dialog saves the label');

const page = read('app/(dashboard)/diagnoses/page.tsx');
for (const needle of ['groupByDiagnosis', 'patientInitials', 'PhotoDetailDialog', 'PhotoCompareDialog', 'comparePredecessor', 'sortPhotos', 'diagnosesTabSelection', 'diagnosesView', 'diagnosesSort']) {
  assert.ok(page.includes(needle), `Diagnoses page wires ${needle}`);
}

const navConfig = read('components/layout/nav-config.ts');
assert.ok(navConfig.includes("href: '/diagnoses'"), 'nav carries the Diagnoses tab');

const escapeBack = read('components/escape-back.tsx');
assert.ok(escapeBack.includes("path === '/diagnoses'"), 'Escape-back maps /diagnoses to the dashboard');

const clinicianType = read('types/clinician.ts');
const authService = read('lib/services/auth-service.ts');
assert.ok(
  clinicianType.includes('diagnosesView') &&
    clinicianType.includes('diagnosesTabSelection') &&
    clinicianType.includes('diagnosesSort'),
  'diagnoses preferences typed on the clinician',
);
assert.ok(
  authService.includes("diagnosesView: parsed.diagnosesView === 'carousel' ? 'carousel' : 'grid'") &&
    authService.includes('diagnosesTabSelection: Array.isArray(parsed.diagnosesTabSelection)') &&
    authService.includes('diagnosesSort: isPhotoSort(parsed.diagnosesSort) ? parsed.diagnosesSort : DEFAULT_PHOTO_SORT'),
  'diagnoses preferences defaulted + sanitised',
);

console.log('self-check-diagnosis-groups: all assertions passed');
