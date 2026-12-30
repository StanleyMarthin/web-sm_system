"use client";

import { useEffect, useState } from "react";
import { useTheme } from "next-themes";

declare global {
  interface Window {
    SmsProfile?: { postMessage(message: string): void };
    SmsProfileAppearance?: { mode: string; theme: string };
  }
}

export function MobileProfileActions({ visible }: { visible: boolean }) {
  const { setTheme } = useTheme();
  const [available, setAvailable] = useState(false);
  const [mode, setMode] = useState("system");

  useEffect(() => {
    setAvailable(Boolean(window.SmsProfile));
    function apply() {
      const params = new URLSearchParams(window.location.search);
      const state = window.SmsProfileAppearance ?? {
        mode: params.get("appearance") ?? "system",
        theme: params.get("theme") ?? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark"),
      };
      if (["system", "light", "dark"].includes(state.mode)) setMode(state.mode);
      if (["light", "dark"].includes(state.theme)) setTheme(state.theme);
    }
    apply();
    window.addEventListener("sms-profile-appearance", apply);
    return () => window.removeEventListener("sms-profile-appearance", apply);
  }, [setTheme]);

  if (!visible || !available) return null;
  return (
    <div className="space-y-4 border-t border-border pt-5">
      <fieldset>
        <legend className="mb-3 text-sm font-medium">Mode Tampilan</legend>
        <div className="grid grid-cols-3 gap-2">
          {[["system", "Sistem"], ["light", "Terang"], ["dark", "Gelap"]].map(([value, label]) => (
            <button key={value} type="button" aria-pressed={mode === value}
              onClick={() => window.SmsProfile?.postMessage(`theme:${value}`)}
              className={`min-h-11 rounded-lg border px-2 text-sm focus-visible:outline-2 focus-visible:outline-primary ${mode === value ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground"}`}>
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <button type="button" onClick={() => window.SmsProfile?.postMessage("logout")}
        className="min-h-11 w-full rounded-lg border border-destructive px-4 text-sm text-destructive focus-visible:outline-2 focus-visible:outline-destructive">
        Logout
      </button>
    </div>
  );
}
