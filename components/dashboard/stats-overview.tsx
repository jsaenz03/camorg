/**
 * StatsOverview
 *
 * KPI row for the dashboard. Renders four structurally identical stat cards
 * from already-loaded patient/photo data — no additional queries — so the
 * row stays one consistent height at every breakpoint: grid cells stretch,
 * the wrappers and cards fill them (h-full), and every card is the same
 * label / value / one-line-hint stack. All four navigate: Patients, Photos,
 * Diagnoses and Compare are real links (anchor semantics, keyboard and
 * middle-click for free).
 */

'use client';

import type { LucideIcon } from 'lucide-react';
import { Images, Users, Columns2, Tags } from 'lucide-react';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import type { PhotoSummary } from '@/lib/services/photo-service';
import type { Patient } from '@/types/patient';
import { startOfDay, subDays } from 'date-fns';

interface StatsOverviewProps {
  patients: Patient[];
  photos: PhotoSummary[];
}

function startOfWeek(): Date {
  // Monday-anchored "this week".
  const now = new Date();
  const day = (now.getDay() + 6) % 7; // 0 = Monday
  return startOfDay(subDays(now, day));
}

export function StatsOverview({ patients, photos }: StatsOverviewProps) {
  const weekStart = startOfWeek();
  const photosThisWeek = photos.filter((p) => p.capturedAt >= weekStart).length;

  // Text-only diagnoses stat (the infographic lives in the Distribution
  // chart widget): labelled photos, and how many distinct labels they share.
  const labelCounts = new Map<string, number>();
  for (const photo of photos) {
    const label = photo.diagnosis?.trim();
    if (!label) continue;
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  const labelledTotal = [...labelCounts.values()].reduce((sum, n) => sum + n, 0);
  const distinctLabels = labelCounts.size;

  const stats: {
    label: string;
    value: number;
    icon: LucideIcon;
    hint: string;
    href: string;
  }[] = [
    { label: 'Patients', value: patients.length, icon: Users, hint: 'Total registered', href: '/patients' },
    { label: 'Photos', value: photos.length, icon: Images, hint: 'All captures', href: '/photos' },
    {
      label: 'Diagnoses',
      value: labelledTotal,
      icon: Tags,
      hint:
        distinctLabels === 0
          ? 'No labelled photos yet'
          : `${distinctLabels} ${distinctLabels === 1 ? 'label' : 'labels'} recorded`,
      href: '/diagnoses',
    },
    {
      label: 'Compare',
      value: photosThisWeek,
      icon: Columns2,
      hint: 'Captures this week',
      href: '/compare',
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
      {stats.map(({ label, value, icon: Icon, hint, href }) => {
        const card = (
          <Card className="h-full transition-colors hover:bg-accent/50">
            <CardContent className="p-5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-muted-foreground">{label}</span>
                <Icon className="size-4 text-muted-foreground" />
              </div>
              <div className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">
                {value}
              </div>
              <p className="mt-1 truncate text-xs text-muted-foreground" title={hint}>
                {hint}
              </p>
            </CardContent>
          </Card>
        );
        // Real links (anchor semantics, keyboard and middle-click for free);
        // the wrapper stretches with the grid cell and h-full keeps the card
        // flush with its neighbours on every row.
        return (
          <Link
            key={label}
            href={href}
            className="block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {card}
          </Link>
        );
      })}
    </div>
  );
}
