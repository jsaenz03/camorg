'use client';

/**
 * PhotoBulkActions
 *
 * The action bar for the galleries' live ⌘/Ctrl multi-selection: the count,
 * a bulk soft-delete and a Clear. Delete asks once in a dialog (the same
 * soft-delete as the detail page — photos land in deleted, restorable while
 * "Show deleted photos" is on), then runs photoService.deletePhoto per
 * selected photo, so access checks, audit entries and patient photo counts
 * behave exactly like single deletes. Photos already in deleted are skipped.
 */

import { useState } from 'react';
import { Loader2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { PhotoRecord } from '@/types/photo';
import { photoService } from '@/lib/services/photo-service';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface PhotoBulkActionsProps {
  /** The live multi-selection. */
  selection: PhotoRecord[];
  /** Deselect everything — the bar's Clear, and after a clean delete. */
  onClear: () => void;
  /** Fired when at least one photo was deleted, so the parent refreshes. */
  onDeleted: () => void;
}

export function PhotoBulkActions({ selection, onClear, onDeleted }: PhotoBulkActionsProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Already-deleted tiles (visible via "Show deleted photos") have nothing
  // left to delete — leave them alone instead of re-stamping deletedAt.
  const deletable = selection.filter((p) => !p.isDeleted);
  const skipped = selection.length - deletable.length;

  // shortcut: sequential per-photo deletes — each runs its own access check,
  // audit entry and patient recount. A partial failure keeps the selection
  // so the stragglers can be retried; upgrade to a batched service call if
  // hundred-photo selections ever matter.
  async function handleDelete() {
    if (isDeleting || deletable.length === 0) return;
    setIsDeleting(true);
    let deleted = 0;
    let firstError: string | null = null;
    for (const photo of deletable) {
      try {
        await photoService.deletePhoto(photo.id);
        deleted += 1;
      } catch (err) {
        firstError ??= err instanceof Error ? err.message : 'Failed to delete photo';
      }
    }
    setIsDeleting(false);
    setConfirmOpen(false);
    if (deleted > 0) {
      onDeleted();
      toast.success(`Deleted ${deleted} ${deleted === 1 ? 'photo' : 'photos'}`);
    }
    if (firstError) {
      const failed = deletable.length - deleted;
      toast.error(`Failed to delete ${failed} ${failed === 1 ? 'photo' : 'photos'}: ${firstError}`);
    } else {
      onClear();
    }
  }

  if (selection.length === 0) return null;

  return (
    <>
      {/* Fixed: the bar renders after the grid, so without this a selection
          made in the top rows hides its own Delete below the fold. Sticky
          can't do the job — it only ever shifts an element within its parent
          box, and the patient timeline's container can start below the fold
          (header + banners + chronology strip above it), leaving the bar
          pinned out of reach. Fixed pins to the viewport bottom on every
          window size instead; inset-x-0 + mx-auto + w-fit centres it without
          transforms. The bar centres on the window, so it sits roughly half a
          sidebar-width left of the content column's own centre — fine on
          normal windows; only a very wide bar on a very narrow one could
          nudge over the docked sidebar panel. z-30 clears the tiles/marquee
          (z-20), stays under dialogs (z-50). */}
      <div className="fixed bottom-4 inset-x-0 z-30 mx-auto flex w-fit max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm shadow-lg">
        <span className="text-muted-foreground">
          {selection.length} selected
          {skipped > 0 && ` · ${skipped} already deleted`}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {deletable.length > 0 && (
            <Button
              variant="destructive"
              size="sm"
              onClick={() => setConfirmOpen(true)}
              disabled={isDeleting}
            >
              <Trash2 className="size-4" />
              Delete
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onClear} disabled={isDeleting}>
            Clear
          </Button>
        </div>
      </div>

      <Dialog open={confirmOpen} onOpenChange={(next) => !isDeleting && setConfirmOpen(next)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              Delete {deletable.length} {deletable.length === 1 ? 'photo' : 'photos'}?
            </DialogTitle>
            <DialogDescription>
              {skipped > 0 && (
                <>
                  {skipped} already-deleted{' '}
                  {skipped === 1 ? 'photo stays as it is' : 'photos stay as they are'}.{' '}
                </>
              )}
              Deleted photos can be restored from each photo&apos;s page while &ldquo;Show deleted
              photos&rdquo; is switched on.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={isDeleting}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDelete()}
              disabled={isDeleting}
              data-confirm-shortcut
            >
              {isDeleting ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Trash2 className="size-4" />
              )}
              Delete {deletable.length === 1 ? 'photo' : `${deletable.length} photos`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
