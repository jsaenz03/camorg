/**
 * The starter diagnosis presets seeded for each clinician on first use.
 *
 * Deliberately dependency-free so scripts/self-check-diagnosis-groups.mjs
 * can import and pin the set directly. A neutral labelling vocabulary of
 * lesions GPs commonly photograph — record-keeping data entry, NOT
 * diagnostic advice: the clinician picks the words, Camog stores them
 * (terms of service, clause 6). AU spellings throughout (naevus,
 * seborrhoeic).
 */

export interface StarterDiagnosis {
  /** Stable seed key: the row id is uuidv5(clinicianId + slug, NAMESPACE),
   *  so re-seeding and restoring dedupe against themselves. */
  slug: string;
  name: string;
}

/** Fixed namespace for the deterministic starter ids (any UUID works; it
 *  just has to never change, or existing seeds stop being recognised). */
export const STARTER_NAMESPACE = '2f4b8d61-93c5-4a7e-b2d0-8e6a1c5f4b90';

/** Order matters: the picker numbers the first nine (press 1–9 to apply),
 *  so the most common labels lead. */
export const STARTER_DIAGNOSES: StarterDiagnosis[] = [
  { slug: 'melanocytic-naevus', name: 'Melanocytic naevus' },
  { slug: 'seborrhoeic-keratosis', name: 'Seborrhoeic keratosis' },
  { slug: 'solar-keratosis', name: 'Solar keratosis (actinic)' },
  { slug: 'solar-lentigo', name: 'Solar lentigo' },
  { slug: 'dermatofibroma', name: 'Dermatofibroma' },
  { slug: 'skin-tag', name: 'Skin tag (acrochordon)' },
  { slug: 'epidermoid-cyst', name: 'Epidermoid cyst' },
  { slug: 'viral-wart', name: 'Viral wart (verruca)' },
  { slug: 'basal-cell-carcinoma', name: 'Basal cell carcinoma' },
  { slug: 'squamous-cell-carcinoma', name: 'Squamous cell carcinoma' },
  { slug: 'melanoma', name: 'Melanoma' },
  { slug: 'eczema-dermatitis', name: 'Eczema (dermatitis)' },
  { slug: 'psoriasis', name: 'Psoriasis' },
  { slug: 'ulcer', name: 'Ulcer' },
];
