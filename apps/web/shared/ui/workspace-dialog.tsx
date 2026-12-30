"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";

export function WorkspaceDialog({ title, onClose, children, pending = false }: {
  title: string; onClose: () => void; children: ReactNode; pending?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  return <dialog ref={dialog} aria-labelledby={titleId} aria-busy={pending}
    onCancel={(event) => { event.preventDefault(); if (!pending) onClose(); }}
    className="m-auto max-h-[90svh] w-[calc(100%-2rem)] max-w-3xl overflow-y-auto border border-border bg-popover p-0 text-foreground shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-sm">
    <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-popover px-4 py-3">
      <h2 id={titleId} className="text-sm font-semibold">{title}</h2>
      <button type="button" disabled={pending} onClick={onClose} aria-label="Tutup dialog" className="inline-flex h-11 w-11 shrink-0 items-center justify-center border border-border text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40"><X aria-hidden="true" className="h-4 w-4" /></button>
    </header>
    <div className="p-4">{children}</div>
  </dialog>;
}
