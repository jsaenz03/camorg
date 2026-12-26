/**
 * PhotosByBodyPartChart → Distribution
 *
 * Donut chart widget with two tabs over the same metric: photo counts per
 * body part, and per recorded diagnosis label (top five + "Other", so the
 * five chart tokens stay meaningful on a broad library). Only buckets with
 * at least one photo are rendered; colours cycle through the chart tokens.
 * Both tabs share the chart's size, radii and empty-state height so the
 * widget never resizes when the tab switches.
 */

'use client';

import { useMemo, useState } from 'react';
import { Cell, Label, Pie, PieChart } from 'recharts';
import type { PhotoSummary } from '@/lib/services/photo-service';
import { BodyPartLabels } from '@/types/body-part';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart';
import { EmptyState } from '@/components/empty-state';
import { Images, Tags } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface PhotosByBodyPartChartProps {
  photos: PhotoSummary[];
}

type Metric = 'part' | 'diagnosis';

/** Diagnoses slices: top five labels, the rest folded into "Other". */
const DIAGNOSIS_SLICES = 5;
const OTHER_KEY = '__other__';

const CHART_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
];

export function PhotosByBodyPartChart({ photos }: PhotosByBodyPartChartProps) {
  const [metric, setMetric] = useState<Metric>('part');

  const bodyPart = useMemo(() => {
    const counts = new Map<string, number>();
    for (const photo of photos) {
      // Photos saved without a body part belong to no bucket here.
      if (!photo.bodyPart) continue;
      counts.set(photo.bodyPart, (counts.get(photo.bodyPart) ?? 0) + 1);
    }
    const entries = Array.from(counts.entries())
      .map(([part, count]) => ({
        key: part,
        // The field the Pie's nameKey reads — the shadcn tooltip resolves
        // the friendly name and colour dot through config[rawKey].
        bodyPart: part,
        label: BodyPartLabels[part as keyof typeof BodyPartLabels] ?? part,
        count,
      }))
      .sort((a, b) => b.count - a.count);
    return { entries, total: entries.reduce((s, e) => s + e.count, 0) };
  }, [photos]);

  const diagnosis = useMemo(() => {
    const counts = new Map<string, number>();
    for (const photo of photos) {
      const label = photo.diagnosis?.trim();
      if (!label) continue;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
    const entries = sorted.slice(0, DIAGNOSIS_SLICES).map(([label, count]) => ({
      key: label,
      diagnosis: label,
      label,
      count,
    }));
    const otherCount = sorted.slice(DIAGNOSIS_SLICES).reduce((sum, [, n]) => sum + n, 0);
    if (otherCount > 0) {
      entries.push({
        key: OTHER_KEY,
        diagnosis: OTHER_KEY,
        label: `Other (${sorted.length - DIAGNOSIS_SLICES} labels)`,
        count: otherCount,
      });
    }
    return { entries, total: entries.reduce((s, e) => s + e.count, 0) };
  }, [photos]);

  const active = metric === 'part' ? bodyPart : diagnosis;
  // Field name the Pie/tooltip read the slice name from (differs per tab).
  const nameKey = metric === 'part' ? 'bodyPart' : 'diagnosis';

  const config: ChartConfig = useMemo(
    () =>
      Object.fromEntries(
        active.entries.map((entry, i) => [
          entry.key,
          { label: entry.label, color: CHART_COLORS[i % CHART_COLORS.length] },
        ]),
      ),
    [active.entries],
  );

  const isEmpty = active.entries.length === 0;

  /** Tooltip row with the slice's share of the total ("12 · 40%"). Replaces
   *  the default row (dot + name + value) per the chart component's
   *  formatter contract. */
  const tooltipFormatter = (
    value: unknown,
    name: unknown,
    item: { payload?: { fill?: string } },
  ) => {
    const count = Number(value ?? 0);
    const pct = active.total > 0 ? Math.round((count / active.total) * 100) : 0;
    const fill = item?.payload?.fill ?? config[String(name)]?.color;
    return (
      <>
        <span
          className="size-2.5 shrink-0 rounded-[2px]"
          style={{ background: fill, borderColor: fill }}
        />
        <div className="flex flex-1 items-center justify-between gap-2 leading-none">
          <span className="text-muted-foreground">{config[String(name)]?.label ?? String(name ?? '')}</span>
          <span className="flex items-baseline gap-1.5 tabular-nums">
            <span className="font-mono font-medium text-foreground">{count.toLocaleString()}</span>
            <span className="text-muted-foreground">{pct}%</span>
          </span>
        </div>
      </>
    );
  };

  return (
    <Card className="flex h-full flex-col">
      {/* One header row (title + tabs) keeps the card the same height as the
          chart widgets beside it; the tabs wrap under the title only at
          extreme UI scale rather than overflowing. The tab labels carry what
          the chart shows, so it needs no description line. */}
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
        <CardTitle className="text-base">Distribution</CardTitle>
        <Tabs value={metric} onValueChange={(v) => setMetric(v as Metric)}>
          <TabsList>
            <TabsTrigger value="part">Body part</TabsTrigger>
            <TabsTrigger value="diagnosis">Diagnoses</TabsTrigger>
          </TabsList>
        </Tabs>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-center">
        {isEmpty ? (
          <div className="flex h-[220px] items-center justify-center">
            <EmptyState
              icon={metric === 'part' ? Images : Tags}
              title="No data yet"
              description={
                metric === 'part'
                  ? 'Capture photos to see the body-part breakdown.'
                  : 'Label photos with a diagnosis (photo details) to see the breakdown.'
              }
            />
          </div>
        ) : (
          <ChartContainer config={config} className="h-[220px] w-full">
            <PieChart>
              <ChartTooltip
                content={<ChartTooltipContent nameKey={nameKey} hideLabel formatter={tooltipFormatter} />}
              />
              <Pie
                data={active.entries}
                dataKey="count"
                nameKey={nameKey}
                innerRadius={52}
                outerRadius={80}
                paddingAngle={2}
              >
                {active.entries.map((entry) => (
                  <Cell key={entry.key} fill={config[entry.key].color} />
                ))}
                <Label
                  content={({ viewBox }) => {
                    if (!viewBox || !('cx' in viewBox)) return null;
                    const { cx, cy } = viewBox as { cx: number; cy: number };
                    return (
                      <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle">
                        <tspan
                          x={cx}
                          y={cy}
                          className="fill-foreground text-2xl font-semibold"
                        >
                          {active.total}
                        </tspan>
                        <tspan
                          x={cx}
                          y={cy + 18}
                          className="fill-muted-foreground text-xs"
                        >
                          {metric === 'part' ? 'photos' : 'labelled'}
                        </tspan>
                      </text>
                    );
                  }}
                />
              </Pie>
            </PieChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
