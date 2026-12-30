"use client";
import { useRef } from "react";
import { createCommandIntent } from "@/shared/api/command-intent";

export function useCommandIntent() {
  const intent = useRef<ReturnType<typeof createCommandIntent> | null>(null);
  intent.current ??= createCommandIntent();
  return intent.current;
}
