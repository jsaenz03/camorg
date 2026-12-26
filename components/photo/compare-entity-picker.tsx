'use client';

/**
 * CompareEntityPicker
 *
 * One side's source picker on the Compare page: a search-as-you-type
 * combobox (cmdk) with a Patients | Diagnoses toggle inside the dropdown.
 * Patients fill a pane with one patient's photos; diagnoses fill it with
 * every photo carrying that label across patients — so a lesion can be
 * held against diagnosed examples or another patient's.
 */

import { useState } from 'react';
import { Check, ChevronsUpDown, Tags, User } from 'lucide-react';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

export type CompareEntityMode = 'patients' | 'diagnoses';

interface CompareEntityPickerProps {
  /** Pane role: "Reference" or "Comparison". */
  label: string;
  mode: CompareEntityMode;
  onModeChange: (mode: CompareEntityMode) => void;
  /** What the trigger shows for the current pick (patient name, diagnosis
      label), or null when nothing is chosen yet. */
  display: string | null;
  /** The raw pick — patient id or diagnosis label — for the row ticks. */
  value: string | null;
  onSelect: (value: string) => void;
  patients: { id: string; name: string; photoCount: number }[];
  diagnoses: { label: string; count: number }[];
}

export function CompareEntityPicker({
  label,
  mode,
  onModeChange,
  display,
  value,
  onSelect,
  patients,
  diagnoses,
}: CompareEntityPickerProps) {
  const [open, setOpen] = useState(false);
  // Controlled so a mode switch clears the previous search with it.
  const [search, setSearch] = useState('');

  const switchMode = (next: string) => {
    setSearch('');
    onModeChange(next as CompareEntityMode);
  };

  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {/* w-full: the grid cell reserves the width, so a long pick never
              resizes the picker (house select-width rule). */}
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={`${label} source`}
            className="w-full justify-between gap-2 font-normal"
          >
            <span className="truncate">{display ?? (mode === 'patients' ? 'Choose a patient' : 'Choose a diagnosis')}</span>
            <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 p-0">
          <div className="border-b p-1.5">
            <Tabs value={mode} onValueChange={switchMode}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="patients">Patients</TabsTrigger>
                <TabsTrigger value="diagnoses">Diagnoses</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <Command>
            <CommandInput
              value={search}
              onValueChange={setSearch}
              placeholder={mode === 'patients' ? 'Search patients…' : 'Search diagnoses…'}
            />
            <CommandList>
              <CommandEmpty>
                {mode === 'patients'
                  ? 'No patients match.'
                  : search
                    ? 'No diagnoses match.'
                    : 'No labelled photos yet — add a diagnosis to a photo first.'}
              </CommandEmpty>
              {mode === 'patients'
                ? patients.map((p) => (
                    <CommandItem
                      key={p.id}
                      // The id in the value keeps same-named patients distinct
                      // for cmdk; the name is what the search matches.
                      value={`${p.name} ${p.id}`}
                      onSelect={() => {
                        onSelect(p.id);
                        setOpen(false);
                      }}
                    >
                      <User className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{p.name}</span>
                      <Badge variant="secondary" className="shrink-0">
                        {p.photoCount}
                      </Badge>
                      <Check
                        className={cn('size-4 shrink-0', mode === 'patients' && value === p.id ? 'opacity-100' : 'opacity-0')}
                      />
                    </CommandItem>
                  ))
                : diagnoses.map((d) => (
                    <CommandItem
                      key={d.label}
                      value={d.label}
                      onSelect={() => {
                        onSelect(d.label);
                        setOpen(false);
                      }}
                    >
                      <Tags className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{d.label}</span>
                      <Badge variant="secondary" className="shrink-0">
                        {d.count}
                      </Badge>
                      <Check
                        className={cn('size-4 shrink-0', mode === 'diagnoses' && value === d.label ? 'opacity-100' : 'opacity-0')}
                      />
                    </CommandItem>
                  ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
