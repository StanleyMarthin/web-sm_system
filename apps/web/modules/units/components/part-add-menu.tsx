"use client";

import { DropdownMenu } from "radix-ui";
import { Plus } from "lucide-react";

export function PartAddMenu({ label, actions }: { label: string; actions: { label: string; onSelect: () => void }[] }) {
  if (!actions.length) return null;
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger aria-label={label} title={label} className="inline-flex min-h-11 min-w-11 items-center justify-center border border-border hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"><Plus className="h-5 w-5" aria-hidden="true" /></DropdownMenu.Trigger>
    <DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={4} collisionPadding={8} className="z-50 min-w-52 max-w-[calc(100vw-16px)] border border-border bg-popover p-1 text-popover-foreground shadow-lg">
      {actions.map(action => <DropdownMenu.Item key={action.label} onSelect={action.onSelect} className="flex min-h-11 cursor-pointer items-center px-3 text-sm outline-none data-[highlighted]:bg-muted">{action.label}</DropdownMenu.Item>)}
    </DropdownMenu.Content></DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
