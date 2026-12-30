"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useTransition, useState } from "react";
import { CheckCircle2, Loader2, Pencil, X } from "lucide-react";
import type { AuthUser } from "@smsystem/contracts/auth";
import { getApiBaseUrl } from "@/shared/api/config/config";

const emailSchema = z.object({
  email: z.string().email("Email tidak valid").or(z.literal("")).optional(),
});

type EmailFormValues = z.infer<typeof emailSchema>;

interface ProfileEmailFormProps {
  user: AuthUser;
  apiBase?: string;
  csrfToken?: string;
  standalone?: boolean;
  onCancel?: () => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

export function ProfileEmailForm({ user, onSuccess, onError, apiBase = getApiBaseUrl(), csrfToken, standalone=false, onCancel }: ProfileEmailFormProps) {
  const [isEditing, setIsEditing] = useState(standalone);
  const [isPending, startTransition] = useTransition();

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isValid },
  } = useForm<EmailFormValues>({
    resolver: zodResolver(emailSchema),
    defaultValues: { email: user.email || "" },
    mode: "onChange",
  });

  const onSubmit = (data: EmailFormValues) => {
    if (data.email === user.email) {
      if(onCancel)onCancel();else setIsEditing(false);
      return;
    }

    startTransition(async () => {
      try {
        const res = await fetch(`${apiBase}/api/profile/me`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...(csrfToken ? { "x-profile-csrf": csrfToken } : {}) },
          credentials: "include",
          body: JSON.stringify({ email: data.email?.trim() || "" }),
        });
        const result = await res.json();
        
        if (!res.ok || !result.success) throw new Error(result.message || "Gagal memperbarui email");
        
        setIsEditing(false);
        reset({ email: data.email?.trim() || "" });
        onSuccess("Email berhasil diperbarui!");
      } catch (err: unknown) {
        onError(err instanceof Error ? err.message : "Terjadi kesalahan");
      }
    });
  };

  if (!isEditing && !standalone) {
    return (
      <div className="bg-card border border-border rounded-xl p-6">
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-base font-medium text-foreground">Informasi Kontak</h3>
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="flex min-h-11 items-center gap-1.5 text-sm text-app-accent-ink/80 hover:text-app-accent-ink transition-colors"
          >
            <Pencil className="w-3 h-3" />
            Edit
          </button>
        </div>
        <div>
          <label htmlFor="profile-email" className="block text-xs font-medium text-muted-foreground mb-1.5 uppercase tracking-wider">
            Email
          </label>
          <div className="px-4 py-2.5 bg-background border border-border rounded-lg text-foreground text-sm">
            {user.email || <span className="text-muted-foreground italic">—</span>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`bg-card border border-border rounded-xl ${standalone ? "p-4" : "p-6"}`}>
      {!standalone && <h3 className="text-base font-medium text-foreground mb-5">Informasi Kontak</h3>}
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-3">
        <div>
          <label htmlFor="profile-email" className="block text-xs font-medium text-muted-foreground mb-1.5 uppercase tracking-wider">
            Email
          </label>
          <input
            id="profile-email"
            autoComplete="email"
            {...register("email")}
            className="w-full px-4 py-2.5 bg-background border border-border rounded-lg text-foreground text-sm outline-none focus:border-primary/50 transition-colors"
            placeholder="nama@email.com"
            autoFocus
          />
          {errors.email && <p className="text-xs text-destructive mt-1">{errors.email.message}</p>}
        </div>
        <div className="flex gap-2 justify-end">
          <button
            type="button"
            onClick={() => {
              if(onCancel){onCancel();return;}
              setIsEditing(false);
              reset();
            }}
            disabled={isPending}
            className="flex min-h-11 items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground hover:text-muted-foreground transition-colors rounded-lg border border-border hover:border-border"
          >
            <X className="w-3 h-3" />
            Batal
          </button>
          <button
            type="submit"
            disabled={isPending || !isValid}
            className="flex min-h-11 items-center gap-1.5 px-4 py-1.5 text-sm bg-primary text-primary-foreground font-medium rounded-lg hover:bg-primary transition-colors disabled:opacity-60"
          >
            {isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
            Simpan
          </button>
        </div>
      </form>
    </div>
  );
}
