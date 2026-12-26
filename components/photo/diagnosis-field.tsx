'use client';

/**
 * DiagnosisField — the clinician-authored diagnosis label on a photo
 * (photo detail dialog). Free text in the clinician's own words, plus a
 * per-clinician preset list ("Presets") seeded with a starter set: pick a
 * row, or press 1–9 while the list is open. Camog stores what the clinician
 * types and never suggests a diagnosis — record-keeping only.
 */

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Tags, X } from 'lucide-react';
import { toast } from 'sonner';

import type { DiagnosisPreset } from '@/types/diagnosis-preset';
import { useAuth } from '@/lib/auth/auth-context';
import { diagnosisPresetService } from '@/lib/services/diagnosis-service';
import { STARTER_DIAGNOSES } from '@/lib/utils/diagnosis-starters';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { HintTooltip } from './hint-tooltip';

const MAX_DIAGNOSIS = 120;

/** Client-side fallback when listing fails (e.g. a read-only licence
 *  blocked seeding) — the starter vocabulary beats an empty picker. */
const STARTER_PRESETS: DiagnosisPreset[] = STARTER_DIAGNOSES.map((d, i) => ({
  id: `starter-${i}`,
  name: d.name,
  createdAt: new Date(0),
}));

interface DiagnosisFieldProps {
  id?: string;
  /** The recorded label; null = none. Absent-vs-null is the caller's save
   *  concern — this field always speaks in null-or-string. */
  value: string | null;
  onChange: (next: string | null) => void;
  disabled?: boolean;
}

export function DiagnosisField({ id, value, onChange, disabled = false }: DiagnosisFieldProps) {
  const { clinician } = useAuth();
  const clinicianId = clinician?.id;
  // null = still loading (vs an empty list).
  const [presets, setPresets] = useState<DiagnosisPreset[] | null>(null);
  const [open, setOpen] = useState(false);

  const reload = useCallback(() => {
    if (!clinicianId) return;
    let mounted = true;
    diagnosisPresetService
      .listPresets(clinicianId)
      .then((list) => {
        if (mounted) setPresets(list);
      })
      .catch(() => {
        if (mounted) setPresets(STARTER_PRESETS);
      });
    return () => {
      mounted = false;
    };
  }, [clinicianId]);

  useEffect(() => reload(), [reload]);

  const list = presets ?? [];
  const text = value ?? '';
  const hasCurrent = text.trim().length > 0;
  const currentIsSaved = list.some(
    (p) => p.name.toLowerCase() === text.trim().toLowerCase(),
  );

  function applyPreset(name: string) {
    onChange(name);
    setOpen(false);
  }

  async function saveCurrentAsPreset() {
    if (!clinicianId) return;
    try {
      await diagnosisPresetService.addPreset(clinicianId, text);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save the preset');
    }
  }

  async function removePreset(preset: DiagnosisPreset) {
    if (!clinicianId) return;
    try {
      await diagnosisPresetService.deletePreset(clinicianId, preset.id);
      reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove the preset');
    }
  }

  /** The modal popover keeps focus (and pointer events) inside its own
   *  content — the diagnosis input can't see keystrokes while the list is
   *  open — so the 1–9 shortcuts are wired on the popover content, where
   *  every keypress while the list is open lands. */
  function applyNumberedPreset(e: React.KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    if (!/^[1-9]$/.test(e.key)) return;
    const preset = list[Number(e.key) - 1];
    if (!preset) return;
    e.preventDefault();
    applyPreset(preset.name);
  }

  /** Same shortcuts when focus stays in the input (list closed — the keys
   *  do nothing there — or a non-modal context). */
  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) return;
    applyNumberedPreset(e);
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Label htmlFor={id}>Diagnosis</Label>
          <HintTooltip label="diagnosis">
            Your label, in your words — Camog records what you type and never
            suggests a diagnosis. Photos sharing a label appear together on
            the Diagnoses tab.
          </HintTooltip>
        </div>
        {/* modal: this field always lives inside a Radix Dialog, and a
            non-modal popover's portaled content sits outside the dialog's
            scroll-lock — the list can't scroll (same fix as Quick text). */}
        <Popover open={open} onOpenChange={setOpen} modal>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
              disabled={disabled}
              aria-label="Choose from your diagnosis presets"
            >
              <Tags className="size-3.5" />
              Presets
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-72 p-1"
            onKeyDown={applyNumberedPreset}
          >
            {presets === null ? (
              <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading…
              </div>
            ) : list.length === 0 ? (
              <p className="px-2 py-3 text-xs text-muted-foreground">
                No presets yet — type a diagnosis below and save it to your list.
              </p>
            ) : (
              <div className="max-h-64 overflow-y-auto overscroll-contain">
                {list.map((preset, i) => (
                  <div
                    key={preset.id}
                    className="group flex items-center gap-1 rounded-md pl-1 pr-1 transition-colors hover:bg-accent"
                  >
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => applyPreset(preset.name)}
                      className="flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1.5 text-left"
                    >
                      {i < 9 && (
                        <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                          {i + 1}
                        </Badge>
                      )}
                      <span className="truncate text-sm">{preset.name}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${preset.name} from your presets`}
                      title="Remove from your list"
                      disabled={disabled}
                      onClick={() => void removePreset(preset)}
                      className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="border-t px-2 py-1.5">
              {hasCurrent && !currentIsSaved ? (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void saveCurrentAsPreset()}
                  className="text-left text-xs text-primary hover:underline"
                >
                  Save “{text.trim()}” to your list
                </button>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  With the list open, press 1–9 to apply.
                </p>
              )}
            </div>
          </PopoverContent>
        </Popover>
      </div>
      <div className="relative">
        <Input
          id={id}
          value={text}
          onChange={(e) => onChange(e.target.value || null)}
          onKeyDown={handleKeyDown}
          placeholder="e.g. Seborrhoeic keratosis — your own label"
          maxLength={MAX_DIAGNOSIS}
          disabled={disabled}
          className="pr-8"
        />
        {hasCurrent && !disabled && (
          <button
            type="button"
            aria-label="Clear diagnosis"
            title="Clear"
            onClick={() => onChange(null)}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}
