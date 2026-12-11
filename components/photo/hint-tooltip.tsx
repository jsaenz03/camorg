'use client';

/**
 * HintTooltip — a small "?" that reveals a short explanation on hover or
 * keyboard focus. Helper copy stays available without permanently taking a
 * line of the layout: the text is unchanged, just hover-to-read.
 *
 * The trigger is a real button (type="button" — both consumers are forms),
 * so the tooltip also opens on keyboard focus, not only on hover, and
 * carries aria-describedby so assistive tech has a path to the text (Radix
 * hides tooltip content from the accessibility tree by default; full SR
 * parity would need a click-to-open Popover instead).
 */

import { useId } from 'react';
import { CircleHelp } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface HintTooltipProps {
  /** What the hint is about — used for the accessible name. */
  label: string;
  /** The helper text revealed on hover/focus. */
  children: string;
}

export function HintTooltip({ label, children }: HintTooltipProps) {
  const contentId = useId();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`About ${label}`}
          aria-describedby={contentId}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground"
        >
          <CircleHelp className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent id={contentId} className="max-w-64">
        {children}
      </TooltipContent>
    </Tooltip>
  );
}
