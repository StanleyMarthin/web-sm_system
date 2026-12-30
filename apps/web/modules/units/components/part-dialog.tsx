"use client";

import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { useRef, type ReactNode } from "react";

export function PartDialog({ title, onClose, children, pending = false, returnFocusId, placement = "center", footer }: {
  title: string; onClose: () => void; children: ReactNode; pending?: boolean; returnFocusId?: string;
  placement?: "center" | "right"; footer?: ReactNode;
}) {
  const previous = useRef<HTMLElement | null>(null);
  return <Dialog.Root open onOpenChange={open => { if (!open && !pending) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70" />
      <Dialog.Content aria-describedby={undefined} aria-busy={pending}
        onOpenAutoFocus={() => { previous.current = document.activeElement as HTMLElement; }}
        onCloseAutoFocus={event => { event.preventDefault(); if (returnFocusId) requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(returnFocusId)?.focus())); else previous.current?.focus(); }}
        onEscapeKeyDown={event => { if (pending) event.preventDefault(); }}
        onInteractOutside={event => event.preventDefault()}
        className={placement === "right"
          ? "fixed inset-y-0 right-0 z-50 flex h-dvh w-full max-w-xl flex-col border-l border-border bg-popover text-foreground shadow-2xl sm:rounded-l-xl"
          : "fixed left-1/2 top-1/2 z-50 max-h-[90svh] w-[calc(100%-2rem)] max-w-5xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto border border-border bg-popover text-foreground shadow-2xl"}>
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-popover px-4 py-3">
          <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
          <Dialog.Close disabled={pending} aria-label="Tutup dialog" className="inline-flex h-11 w-11 shrink-0 items-center justify-center border border-border hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40"><X className="h-4 w-4" aria-hidden="true" /></Dialog.Close>
        </header>
        <div className={placement === "right" ? "min-h-0 flex-1 overflow-y-auto p-5" : "p-4"}>{children}</div>
        {footer ? <footer className="shrink-0 border-t border-border bg-popover p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{footer}</footer> : null}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
