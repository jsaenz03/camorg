'use client';

/**
 * Compare page
 *
 * Cross-patient lesion comparison. Each pane picks a source with a
 * search-as-you-type combobox — a patient (their photos) or a recorded
 * diagnosis (every photo carrying that label across patients) — so a
 * lesion can be held against diagnosed examples or another patient's.
 * The same patient twice gives the before/after workflow. Static-export
 * friendly: /compare?patient=<id> preselects the Reference pane.
 */

import { Suspense, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Columns2, Users } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/empty-state';
import { PhotoCompareView } from '@/components/photo/photo-compare-view';
import {
  CompareEntityPicker,
  type CompareEntityMode,
} from '@/components/photo/compare-entity-picker';
import { usePatients } from '@/lib/hooks/use-patients';
import { usePhotos } from '@/lib/hooks/use-photos';
import { useAllPhotos } from '@/lib/hooks/use-all-photos';
import { groupByDiagnosis } from '@/lib/utils/diagnosis-groups';
import { Skeleton } from '@/components/ui/skeleton';

function CompareView() {
  const searchParams = useSearchParams();
  const { patients, isLoading: patientsLoading } = usePatients({ includeArchived: true });
  // Diagnosis pools: the labelled set across patients (same source as the
  // Diagnoses tab — joined patient names let the panes say whose photo it is).
  const {
    photos: labelledPhotos,
    isLoading: labelledLoading,
    error: labelledError,
    refresh: refreshLabelled,
  } = useAllPhotos({ pageSize: 400 });

  // Each pane has a source mode (patients | diagnoses) and a pick — a
  // patient id or a diagnosis label, interpreted by the mode.
  const [modeA, setModeA] = useState<CompareEntityMode>('patients');
  const [modeB, setModeB] = useState<CompareEntityMode>('patients');
  const [pickA, setPickA] = useState<string | null>(() => searchParams.get('patient'));
  const [pickB, setPickB] = useState<string | null>(null);

  // Reference pick: keep a valid deep-linked patient, otherwise the first
  // patient that actually has photos. (Re-seeds when a pane returns from
  // diagnosis mode to patients with nothing chosen.)
  useEffect(() => {
    if (modeA !== 'patients' || patientsLoading || patients.length === 0) return;
    setPickA((cur) => {
      if (cur && patients.some((p) => p.id === cur)) return cur;
      const withPhotos = patients.filter((p) => p.photoCount > 0);
      return withPhotos[0]?.id ?? patients[0].id;
    });
  }, [modeA, patientsLoading, patients]);

  // Comparison pick: the next patient with photos, so the page opens on a
  // genuine cross-patient pair; with a single patient it degrades to the
  // before/after workflow.
  useEffect(() => {
    if (modeB !== 'patients' || patientsLoading || patients.length === 0) return;
    setPickB((cur) => {
      if (cur && patients.some((p) => p.id === cur)) return cur;
      const others = patients.filter((p) => p.photoCount > 0 && p.id !== pickA);
      return (
        others[0]?.id ?? patients.find((p) => p.id !== pickA)?.id ?? pickA ?? null
      );
    });
  }, [modeB, patientsLoading, patients, pickA]);

  // Diagnosis labels for the pickers (label + count), and the pool for a
  // picked label — same grouping as the Diagnoses tab (exact-string match).
  const diagnosisGroups = useMemo(() => groupByDiagnosis(labelledPhotos), [labelledPhotos]);
  const diagnoses = useMemo(
    () => diagnosisGroups.map((g) => ({ label: g.diagnosis, count: g.photos.length })),
    [diagnosisGroups],
  );
  const poolForDiagnosis = useMemo(() => {
    const byLabel = new Map(diagnosisGroups.map((g) => [g.diagnosis, g.photos]));
    return (pick: string | null) => (pick ? (byLabel.get(pick) ?? []) : []);
  }, [diagnosisGroups]);

  // Patient pools come from the patient-scoped hook (mode-gated: a pane in
  // diagnosis mode fetches nothing); diagnosis pools slice the labelled set.
  const leftPatient = usePhotos({ patientId: modeA === 'patients' ? (pickA ?? undefined) : undefined });
  const rightPatient = usePhotos({ patientId: modeB === 'patients' ? (pickB ?? undefined) : undefined });

  const leftPool = modeA === 'patients' ? leftPatient.photos : poolForDiagnosis(pickA);
  const rightPool = modeB === 'patients' ? rightPatient.photos : poolForDiagnosis(pickB);
  const poolsLoading =
    patientsLoading ||
    labelledLoading ||
    (modeA === 'patients' && leftPatient.isLoading) ||
    (modeB === 'patients' && rightPatient.isLoading);

  const labelFor = (title: string, mode: CompareEntityMode, pick: string | null) => {
    if (mode === 'patients') {
      const name = patients.find((p) => p.id === pick)?.name;
      return name ? `${title} — ${name}` : title;
    }
    return pick ? `${title} — ${pick}` : title;
  };

  const displayFor = (mode: CompareEntityMode, pick: string | null) =>
    mode === 'patients' ? (patients.find((p) => p.id === pick)?.name ?? null) : pick;

  return (
    <div className="container mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-10">
      <PageHeader
        title="Compare"
        description="Put lesions side by side — across patients, against a recorded diagnosis, or the same patient over time."
      />

      {patientsLoading ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
          <Skeleton className="h-[60dvh] rounded-lg" />
        </div>
      ) : patients.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No patients yet"
          description="Register a patient and capture photos to start comparing lesions."
        />
      ) : (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2">
            <CompareEntityPicker
              label="Reference"
              mode={modeA}
              onModeChange={setModeA}
              display={displayFor(modeA, pickA)}
              value={pickA}
              onSelect={setPickA}
              patients={patients}
              diagnoses={diagnoses}
            />
            <CompareEntityPicker
              label="Comparison"
              mode={modeB}
              onModeChange={setModeB}
              display={displayFor(modeB, pickB)}
              value={pickB}
              onSelect={setPickB}
              patients={patients}
              diagnoses={diagnoses}
            />
          </div>

          <div className="flex h-[64dvh] min-h-[420px] flex-col">
            {poolsLoading ? (
              <div className="grid h-full grid-cols-2 gap-2 rounded-lg border">
                <Skeleton className="h-full w-full rounded-none" />
                <Skeleton className="h-full w-full rounded-none" />
              </div>
            ) : (
              <PhotoCompareView
                leftPool={leftPool}
                rightPool={rightPool}
                leftLabel={labelFor('Reference', modeA, pickA)}
                rightLabel={labelFor('Comparison', modeB, pickB)}
                showFilters={false}
              />
            )}
          </div>

          <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Columns2 className="size-3.5" />
            Panes are anchored: drag or scroll either photo to move both together. Toggle Anchor
            off to frame each photo on its own.
          </p>
        </>
      )}
      {/* Patient-mode comparing survives a labelled-photos load failure — a
          diagnosis-mode pane just shows an empty pool until this retry lands. */}
      {labelledError && !patientsLoading && (
        <p className="mt-1 text-xs text-muted-foreground">
          Diagnosis search is unavailable ({labelledError.message}) —{' '}
          <button type="button" className="text-primary underline" onClick={() => void refreshLabelled()}>
            retry
          </button>
        </p>
      )}
    </div>
  );
}

export default function ComparePage() {
  return (
    <Suspense
      fallback={
        <div className="container mx-auto max-w-6xl px-4 py-8 md:px-6 md:py-10">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="mt-2 h-4 w-80" />
          <Skeleton className="mt-8 h-[60dvh] rounded-lg" />
        </div>
      }
    >
      <CompareView />
    </Suspense>
  );
}
