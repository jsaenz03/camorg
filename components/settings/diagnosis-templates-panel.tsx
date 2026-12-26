'use client';

/**
 * Settings → Templates → Diagnosis templates: the signed-in clinician's
 * diagnosis preset list — the vocabulary the photo detail dialog's
 * "Presets" picker offers (and what the Compare page's diagnosis search
 * matches). Per clinician by design, same as note templates: adding,
 * removing and restoring the starter set lives here because typing a label
 * on a photo only ever saved one preset at a time.
 */

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Plus, RotateCcw, Trash2 } from 'lucide-react';

import type { DiagnosisPreset } from '@/types/diagnosis-preset';
import { useAuth } from '@/lib/auth/auth-context';
import { diagnosisPresetService } from '@/lib/services/diagnosis-service';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const MAX_PRESET_NAME = 80;

export function DiagnosisTemplatesPanel() {
  const { clinician } = useAuth();
  const clinicianId = clinician?.id ?? '';
  const [presets, setPresets] = useState<DiagnosisPreset[] | null>(null);
  const [name, setName] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  const refresh = useCallback(async () => {
    if (!clinicianId) return;
    try {
      setPresets(await diagnosisPresetService.listPresets(clinicianId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load diagnosis templates');
    }
  }, [clinicianId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function add() {
    const trimmed = name.trim();
    if (!trimmed) return;
    if (presets?.some((p) => p.name.toLowerCase() === trimmed.toLowerCase())) {
      toast.info('Already in your list');
      return;
    }
    setIsAdding(true);
    try {
      await diagnosisPresetService.addPreset(clinicianId, trimmed);
      setName('');
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add the diagnosis');
    } finally {
      setIsAdding(false);
    }
  }

  async function remove(id: string) {
    if (confirmId !== id) {
      setConfirmId(id);
      return;
    }
    setConfirmId(null);
    try {
      await diagnosisPresetService.deletePreset(clinicianId, id);
      toast.success('Diagnosis removed');
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    }
  }

  async function restoreStarters() {
    try {
      await diagnosisPresetService.restoreStarters(clinicianId);
      toast.success('Starter diagnoses restored');
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Restore failed');
    }
  }

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
        <div>
          <CardTitle>Diagnosis templates</CardTitle>
          <CardDescription>
            Your diagnosis vocabulary — the list the &ldquo;Presets&rdquo; picker
            on a photo&rsquo;s details offers. Yours only, not shared with other
            clinicians. The first nine are numbered (press that key while the
            picker is open).
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Add row: type the label, press Enter or Add. Duplicates (spelling
            differences aside) are caught before the service round-trip. */}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Seborrhoeic keratosis"
            maxLength={MAX_PRESET_NAME}
            aria-label="New diagnosis label"
          />
          <Button type="submit" size="sm" disabled={isAdding || !name.trim()}>
            {isAdding ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Plus className="mr-1 size-4" />}
            Add
          </Button>
        </form>

        {presets === null ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading…
          </div>
        ) : presets.length === 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              No diagnoses in your list. Add your own above, or bring back the
              starter set.
            </p>
            <Button variant="outline" size="sm" onClick={restoreStarters}>
              <RotateCcw className="mr-1 size-4" /> Restore starter diagnoses
            </Button>
          </div>
        ) : (
          <>
            <ul className="divide-y">
              {presets.map((preset, i) => (
                <li key={preset.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                  {i < 9 && (
                    <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                      {i + 1}
                    </Badge>
                  )}
                  <p className="min-w-0 flex-1 truncate text-sm">{preset.name}</p>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${preset.name} from your list`}
                    className={confirmId === preset.id ? 'text-destructive' : undefined}
                    onClick={() => remove(preset.id)}
                  >
                    <Trash2 className="size-4" />
                    {confirmId === preset.id ? 'Confirm' : null}
                  </Button>
                </li>
              ))}
            </ul>
            <div>
              <Button variant="outline" size="sm" onClick={restoreStarters}>
                <RotateCcw className="mr-1 size-4" /> Restore starter diagnoses
              </Button>
              <p className="mt-1.5 text-xs text-muted-foreground">
                Adds back any starter diagnoses you&rsquo;ve removed. Your own
                entries are never touched.
              </p>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
