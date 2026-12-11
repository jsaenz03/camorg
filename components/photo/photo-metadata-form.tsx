/**
 * PhotoMetadataForm Component
 *
 * Form for entering photo metadata: patient name, body part, subpart, clinical notes.
 * Uses react-hook-form + Zod validation + shadcn/ui components.
 */

'use client';

import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { format } from 'date-fns';
import { CalendarIcon, Loader2 } from 'lucide-react';
import {
  BodyPart,
  BodyPartLabels,
  BILATERAL_BODY_PARTS,
} from '@/types/body-part';
import { parseDobInput } from '@/lib/utils/date-formatting';
import { useAuth } from '@/lib/auth/auth-context';
import { BodyMapPicker } from '@/components/patient/body-map-picker';
import { DobInput } from '@/components/patient/dob-input';
import { ClinicalNotesField } from '@/components/photo/clinical-notes-field';
import { SubpartInput } from '@/components/photo/subpart-suggestions';
import { HintTooltip } from '@/components/photo/hint-tooltip';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

/**
 * Form schema for photo metadata
 * (subset of photoRecordCreateSchema - only user-editable fields)
 */
const photoMetadataFormSchema = z.object({
  patientName: z
    .string()
    .min(1, 'Patient name is required')
    .max(100, 'Patient name must be 100 characters or less')
    .trim(),
  /** Optional date of birth for a newly created patient (free text, parsed). */
  patientDob: z
    .string()
    .refine(
      (v) => !v.trim() || parseDobInput(v) !== null,
      'Enter a valid date, e.g. 4/2/85 or 04/02/1985',
    ),
  /** Optional patient email: saved when the patient is created here, or
      recorded onto the matched existing patient at capture time. Only ever
      used to prefill the recipient on report email drafts. */
  patientEmail: z
    .string()
    .trim()
    .max(254, 'Email must be 254 characters or less')
    .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid email address'),
  /** Optional: a photo saved without one inherits the body part of the
      photo it is linked into a series with. */
  bodyPart: z.nativeEnum(BodyPart, {
    message: 'Please select a body part',
  }).optional(),
  /** Patient's side for bilateral regions; unset for central ones. */
  laterality: z.enum(['left', 'right']).optional(),
  subpart: z
    .string()
    .max(100, 'Subpart must be 100 characters or less')
    .optional()
    .or(z.literal('')),
  /** Exact X mark from the body map: normalized 0..1 + which diagram + face. */
  pinX: z.number().min(0).max(1).optional(),
  pinY: z.number().min(0).max(1).optional(),
  pinSpace: z.enum(['body', 'part']).optional(),
  pinView: z.enum(['front', 'back']).optional(),
  clinicalNotes: z
    .string()
    .max(2000, 'Clinical notes must be 2000 characters or less')
    .optional()
    .or(z.literal('')),
  /** Optional override of the capture date (for importing older photos). */
  capturedAt: z.date().optional(),
});

export type PhotoMetadataFormValues = z.infer<typeof photoMetadataFormSchema>;

interface PhotoMetadataFormProps {
  onSubmit: (data: PhotoMetadataFormValues) => void;
  onCancel?: () => void;
  defaultValues?: Partial<PhotoMetadataFormValues>;
  isSubmitting?: boolean;
  /**
   * Freeze the patient name/DOB fields. Set by the upload dialog, which
   * saves to a fixed patient — an edit there used to look accepted while
   * being silently ignored (wrong-patient filing risk).
   */
  patientLocked?: boolean;
}

export function PhotoMetadataForm({
  onSubmit,
  onCancel,
  defaultValues,
  isSubmitting = false,
  patientLocked = false,
}: PhotoMetadataFormProps) {
  const { clinician } = useAuth();
  const form = useForm<PhotoMetadataFormValues>({
    resolver: zodResolver(photoMetadataFormSchema),
    defaultValues: {
      patientName: defaultValues?.patientName || '',
      patientDob: defaultValues?.patientDob || '',
      patientEmail: defaultValues?.patientEmail || '',
      bodyPart: defaultValues?.bodyPart || undefined,
      laterality: defaultValues?.laterality,
      subpart: defaultValues?.subpart || '',
      pinX: defaultValues?.pinX,
      pinY: defaultValues?.pinY,
      pinSpace: defaultValues?.pinSpace,
      pinView: defaultValues?.pinView,
      clinicalNotes: defaultValues?.clinicalNotes || '',
    },
  });

  // Laterality only makes sense for paired regions — clear it when the part
  // changes to a central one so a stale side never reaches the database.
  const bodyPartValue = form.watch('bodyPart');
  const isBilateral = bodyPartValue ? BILATERAL_BODY_PARTS.has(bodyPartValue) : false;
  useEffect(() => {
    if (bodyPartValue && !BILATERAL_BODY_PARTS.has(bodyPartValue)) {
      if (form.getValues('laterality')) form.setValue('laterality', undefined);
    }
  }, [bodyPartValue, form]);

  // The capture-date calendar pops out of a bounded dialog (capture and
  // photo-upload dialogs), so it collides against the dialog card and clamps
  // to the space it leaves — the same containment the DOB input uses; a
  // short window scrolls the calendar inside the popover instead of letting
  // it run past the dialog's bottom edge.
  const dateTriggerRef = useRef<HTMLButtonElement>(null);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [dateBoundary, setDateBoundary] = useState<HTMLElement | undefined>(undefined);

  // The X mark belongs to the part (and its diagram) it was placed on — drop
  // it whenever the part or side changes outside the body map.
  const clearPin = () => {
    form.setValue('pinX', undefined, { shouldDirty: true });
    form.setValue('pinY', undefined, { shouldDirty: true });
    form.setValue('pinSpace', undefined, { shouldDirty: true });
    form.setValue('pinView', undefined, { shouldDirty: true });
  };
  const pinX = form.watch('pinX');
  const pinY = form.watch('pinY');
  const pinSpace = form.watch('pinSpace');
  const pinView = form.watch('pinView');
  const activePin =
    pinX !== undefined && pinY !== undefined && pinSpace !== undefined
      ? { x: pinX, y: pinY, space: pinSpace, view: pinView ?? 'front' }
      : null;

  const handleSubmit = (data: PhotoMetadataFormValues) => {
    // Transform empty strings to null for optional fields
    const transformedData = {
      ...data,
      laterality: isBilateral ? (data.laterality ?? null) : null,
      subpart: data.subpart === '' ? null : data.subpart,
      clinicalNotes: data.clinicalNotes === '' ? null : data.clinicalNotes,
      pinX: data.pinX ?? null,
      pinY: data.pinY ?? null,
      pinSpace: data.pinSpace ?? null,
      pinView: data.pinView ?? null,
    };
    onSubmit(transformedData as PhotoMetadataFormValues);
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(handleSubmit)} className="flex min-h-0 flex-1 flex-col">
        {/* Fields scroll on their own; the action bar below stays pinned
            (same pattern as the photo detail dialog), so Save stays
            reachable mid-scroll in the capture dialog. In an unconstrained
            container the region simply grows — no scrollbar appears.
            ScrollArea draws its bar as an overlay: a native scrollbar would
            steal ~15px of pane width and squish the fields each time it
            appeared (classic scrollbars on Windows). */}
        <ScrollArea className="min-h-0 flex-1">
          {/* px-4 keeps the boxes clear of the scroll region's clip edges:
              a focused input's ring paints 3px outside its box and the
              viewport clips at x=0, so the left needs the same room as the
              right — where the padding also keeps the 10px overlay bar off
              the boxes. */}
          <div className="space-y-6 px-4">
        {/* Patient Name */}
        <FormField
          control={form.control}
          name="patientName"
          render={({ field }) => (
            <FormItem>
                <FormLabel>
                  Patient name <span className="text-destructive">*</span>
                </FormLabel>
              <FormControl>
                <Input
                  placeholder="Enter patient name"
                  {...field}
                  disabled={isSubmitting}
                  readOnly={patientLocked}
                  autoFocus
                />
              </FormControl>
              {patientLocked ? (
                <FormDescription>Fixed — this photo saves to the open patient&rsquo;s file.</FormDescription>
              ) : (
                <FormMessage />
              )}
            </FormItem>
          )}
        />

        {/* Patient Date of Birth (optional, used when creating the patient) */}
        <FormField
          control={form.control}
          name="patientDob"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center gap-1">
                <FormLabel>Date of birth</FormLabel>
                {!patientLocked && (
                  <HintTooltip label="date of birth">
                    Optional — type it (e.g. 4/2/85) or use the calendar.
                    Enables search by date of birth.
                  </HintTooltip>
                )}
              </div>
              <FormControl>
                <DobInput
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  disabled={isSubmitting || patientLocked}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Patient Email (optional) */}
        <FormField
          control={form.control}
          name="patientEmail"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center gap-1">
                <FormLabel>Email (optional)</FormLabel>
                {!patientLocked && (
                  <HintTooltip label="patient email">
                    Saved on the patient record and used to prefill the
                    recipient when you email a report draft. Leave blank for
                    none.
                  </HintTooltip>
                )}
              </div>
              <FormControl>
                <Input
                  type="email"
                  placeholder="patient@example.com"
                  {...field}
                  value={field.value ?? ''}
                  disabled={isSubmitting || patientLocked}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Body Part */}
        <FormField
          control={form.control}
          name="bodyPart"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center gap-1">
                <FormLabel>Body part</FormLabel>
                <HintTooltip label="body part">
                  Optional — a photo saved without one takes the body part of
                  the photo it is linked into a series with.
                </HintTooltip>
              </div>
              <div className="flex gap-2">
                <Select
                  onValueChange={(v) => {
                    field.onChange(v);
                    clearPin();
                  }}
                  value={field.value ?? ''}
                  disabled={isSubmitting}
                >
                  <FormControl>
                    {/* flex-1: the trigger must fill the row — the default w-fit
                        resizes with the selected label and shoves the body-map
                        button sideways on every change. */}
                    <SelectTrigger className="min-w-0 flex-1">
                      <SelectValue placeholder="Select body part" />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {Object.values(BodyPart).map((bodyPart) => (
                      <SelectItem key={bodyPart} value={bodyPart}>
                        {BodyPartLabels[bodyPart]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <BodyMapPicker
                  value={field.value}
                  laterality={form.watch('laterality') ?? null}
                  pin={activePin}
                  onPinChange={(p) => {
                    form.setValue('pinX', p?.x, { shouldDirty: true });
                    form.setValue('pinY', p?.y, { shouldDirty: true });
                    form.setValue('pinSpace', p?.space, { shouldDirty: true });
                    form.setValue('pinView', p?.view, { shouldDirty: true });
                  }}
                  onSelect={(part, side) => {
                    field.onChange(part);
                    form.setValue('laterality', side ?? undefined, { shouldDirty: true });
                  }}
                  disabled={isSubmitting}
                />
              </div>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Side comes from the body map: tapping a bilateral region (or its
            detail diagram) sets the patient's side — no separate control. */}

        {/* Subpart */}
        <FormField
          control={form.control}
          name="subpart"
          render={({ field }) => (
            <FormItem>
              <div className="flex items-center gap-1">
                <FormLabel htmlFor="capture-subpart">Subpart</FormLabel>
                <HintTooltip label="subpart">
                  Specify the anatomical detail or region within the body part
                </HintTooltip>
              </div>
              <SubpartInput
                id="capture-subpart"
                bodyPart={bodyPartValue ?? null}
                value={field.value ?? ''}
                onChange={field.onChange}
                disabled={isSubmitting}
                enabled={clinician?.preferences.showSubpartSuggestions ?? true}
              />
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Clinical Notes */}
        <FormField
          control={form.control}
          name="clinicalNotes"
          render={({ field }) => (
            <FormItem>
              <ClinicalNotesField
                id="clinical-notes"
                value={field.value ?? ''}
                onChange={field.onChange}
                disabled={isSubmitting}
                patientName={form.watch('patientName')}
                bodyPartLabel={bodyPartValue ? BodyPartLabels[bodyPartValue] : null}
                error={<FormMessage />}
              />
            </FormItem>
          )}
        />

        {/* Capture Date (optional override) */}
        <FormField
          control={form.control}
          name="capturedAt"
          render={({ field }) => (
            <FormItem className="flex flex-col">
              <div className="flex items-center gap-1">
                <FormLabel>Capture date</FormLabel>
                <HintTooltip label="capture date">
                  Back-date this photo, e.g. when importing an older capture.
                </HintTooltip>
              </div>
              <Popover
                open={datePickerOpen}
                onOpenChange={(open) => {
                  setDateBoundary(
                    open
                      ? (dateTriggerRef.current?.closest<HTMLElement>('[data-slot="dialog-content"]') ?? undefined)
                      : undefined,
                  );
                  setDatePickerOpen(open);
                }}
              >
                <PopoverTrigger asChild>
                  <FormControl>
                    <Button
                      ref={dateTriggerRef}
                      type="button"
                      variant="outline"
                      role="combobox"
                      disabled={isSubmitting}
                      className={cn(
                        'w-full justify-between text-left font-normal',
                        !field.value && 'text-muted-foreground',
                      )}
                    >
                      {field.value ? (
                        format(field.value, 'd MMM yyyy')
                      ) : (
                        'Use actual capture time'
                      )}
                      <CalendarIcon className="size-4 opacity-50" />
                    </Button>
                  </FormControl>
                </PopoverTrigger>
                <PopoverContent
                  className="w-auto max-h-(--radix-popover-content-available-height) overflow-y-auto p-0"
                  align="start"
                  collisionBoundary={dateBoundary}
                >
                  <Calendar
                    mode="single"
                    selected={field.value}
                    onSelect={field.onChange}
                    disabled={(date) => date > new Date() || date < new Date('1900-01-01')}
                  />
                </PopoverContent>
              </Popover>
              <FormMessage />
            </FormItem>
          )}
        />
          </div>
        </ScrollArea>

        {/* Actions */}
        <div className="flex shrink-0 justify-end gap-3 border-t pt-4">
          {onCancel && (
            <Button type="button" variant="outline" onClick={onCancel} disabled={isSubmitting}>
              Cancel
            </Button>
          )}
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                Saving…
              </>
            ) : (
              'Save photo'
            )}
          </Button>
        </div>
      </form>
    </Form>
  );
}
