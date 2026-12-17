'use client';

/**
 * DropZone
 *
 * Makes a container accept dragged files: an overlay appears while a file
 * drag hovers, and dropped File objects are handed to onFiles for the host
 * to validate and enqueue (each host keeps its own type/size rules).
 *
 * dragenter/dragleave fire on every child boundary crossing, so activity is
 * tracked with a depth counter instead of a boolean — the overlay would
 * otherwise flicker. Events stop at the DropZone (stopPropagation) so
 * PhotoUpload's window-level drop target on the same page doesn't also
 * claim the drop and open its metadata dialog underneath.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Loader2, UploadCloud } from 'lucide-react';
import { cn } from '@/lib/utils';

interface DropZoneProps {
  /** Called with the dropped files; the host validates and consumes them. */
  onFiles: (files: File[]) => void;
  /** Overlay hint shown while a file drag hovers, e.g. "Drop to attach". */
  label: string;
  className?: string;
  children: ReactNode;
  /** Ignores drags while true (e.g. mid-upload). */
  disabled?: boolean;
}

export function DropZone({ onFiles, label, className, children, disabled = false }: DropZoneProps) {
  const [isActive, setIsActive] = useState(false);
  // Drag ended in-window; WebKit is materialising the Finder file promises
  // and the drop event hasn't arrived yet (macOS delay before onFiles runs).
  const [isReceiving, setIsReceiving] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  // Nested elements re-fire dragenter/leave; the counter finds true idleness.
  const depthRef = useRef(0);
  // Latest callback without re-binding the listeners on every render.
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;

  useEffect(() => {
    if (disabled) {
      depthRef.current = 0;
      setIsActive(false);
      setIsReceiving(false);
      return;
    }

    const hasFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files');

    // The overlay must never stick, but it must also not vanish the instant
    // drag events pause: after an in-window release, WebKit materialises the
    // Finder file promises BEFORE the drop event arrives. So the self-heal
    // timer transitions to a "receiving" state instead of clearing outright,
    // with its own safety timeout in case the drop never comes.
    let clearTimer: number | undefined;
    let receivingTimer: number | undefined;
    const armClearTimer = () => {
      window.clearTimeout(clearTimer);
      clearTimer = window.setTimeout(() => {
        depthRef.current = 0;
        setIsActive(false);
        setIsReceiving(true);
        window.clearTimeout(receivingTimer);
        receivingTimer = window.setTimeout(() => setIsReceiving(false), 15000);
      }, 400);
    };
    const settle = () => {
      window.clearTimeout(clearTimer);
      window.clearTimeout(receivingTimer);
      depthRef.current = 0;
      setIsActive(false);
      setIsReceiving(false);
    };

    const handleDragEnter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      depthRef.current += 1;
      setIsActive(true);
      setIsReceiving(false);
      armClearTimer();
    };
    // Required for drop to fire; stopped so the window overlay stays quiet.
    const handleDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      armClearTimer();
    };
    // No hasFiles filter here — some engines drop dataTransfer types on
    // dragleave, and a missed leave would strand the overlay open.
    const handleDragLeave = (event: DragEvent) => {
      event.stopPropagation();
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setIsActive(false);
      if (event.relatedTarget === null) setIsReceiving(false);
    };
    // On drop, dataTransfer.files is the authority — the types list can lie
    // on the drop event — and the overlay resets BEFORE any guard.
    const handleDrop = (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      settle();
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) onFilesRef.current(files);
    };

    // The wrapper div is stable across renders, so the listeners attach once.
    const el = containerRef.current;
    if (!el) return;
    el.addEventListener('dragenter', handleDragEnter);
    el.addEventListener('dragover', handleDragOver);
    el.addEventListener('dragleave', handleDragLeave);
    el.addEventListener('drop', handleDrop);
    return () => {
      window.clearTimeout(clearTimer);
      window.clearTimeout(receivingTimer);
      el.removeEventListener('dragenter', handleDragEnter);
      el.removeEventListener('dragover', handleDragOver);
      el.removeEventListener('dragleave', handleDragLeave);
      el.removeEventListener('drop', handleDrop);
    };
  }, [disabled]);

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      {children}
      {(isActive || isReceiving) && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-primary bg-background/80 p-4">
          {isReceiving ? (
            <div className="flex items-center gap-2 text-sm font-medium text-primary">
              <Loader2 className="size-4 animate-spin" aria-hidden />
              Receiving files…
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm font-medium text-primary">
              <UploadCloud className="size-4" aria-hidden />
              {label}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
