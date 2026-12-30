"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useTransition, useState, useEffect } from "react";
import { Eye, EyeOff, Loader2, Lock, X } from "lucide-react";
import { getApiBaseUrl } from "@/shared/api/config/config";

const passwordSchema = z.object({
  currentPassword: z.string().min(1, "Password saat ini wajib diisi"),
  newPassword: z.string().min(6, "Password baru minimal 6 karakter"),
  confirmPassword: z.string().min(6, "Konfirmasi password minimal 6 karakter"),
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: "Password tidak cocok",
  path: ["confirmPassword"],
});

type PasswordFormValues = z.infer<typeof passwordSchema>;

interface ProfilePasswordFormProps {
  apiBase?: string;
  csrfToken?: string;
  standalone?: boolean;
  onCancel?: () => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

export function ProfilePasswordForm({ onSuccess, onError, apiBase = getApiBaseUrl(), csrfToken, standalone=false, onCancel }: ProfilePasswordFormProps) {
  const [isEditing, setIsEditing] = useState(standalone);
  useEffect(() => {
    if (window.location.hash === "#password") setIsEditing(true);
  }, []);
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [isPending, startTransition] = useTransition();

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isValid },
  } = useForm<PasswordFormValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: {
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
    },
    mode: "onChange",
  });

  const newPasswordValue = watch("newPassword") || "";

  const onSubmit = (data: PasswordFormValues) => {
    startTransition(async () => {
      try {
        const res = await fetch(`${apiBase}/api/profile/password`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(csrfToken ? { "x-profile-csrf": csrfToken } : {}) },
          credentials: "include",
          body: JSON.stringify({ 
            currentPassword: data.currentPassword, 
            newPassword: data.newPassword 
          }),
        });
        const result = await res.json();
        
        if (!res.ok || !result.success) throw new Error(result.message || "Gagal ganti password");
        
        setIsEditing(false);
        reset();
        onSuccess("Password berhasil diperbarui!");
      } catch (err: unknown) {
        onError(err instanceof Error ? err.message : "Terjadi kesalahan");
      }
    });
  };

  if (!isEditing && !standalone) {
    return (
      <div id="password" className="scroll-mt-24 bg-card border border-border rounded-xl p-6">
        <div className="flex items-center justify-between mb-5">
          <div>
            <h3 className="text-base font-medium text-foreground">Keamanan Akun</h3>
            <p className="text-xs text-muted-foreground mt-0.5">Ubah password akun Anda</p>
          </div>
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="flex min-h-11 items-center gap-1.5 text-sm text-app-accent-ink/80 hover:text-app-accent-ink transition-colors"
          >
            <Lock className="w-3 h-3" />
            Ganti Password
          </button>
        </div>
        <div className="flex items-center gap-3 px-4 py-3 bg-background border border-border rounded-lg">
          <Lock className="w-4 h-4 text-foreground/20 shrink-0" />
          <span className="text-xs text-muted-foreground">Password tersimpan sebagai hash yang aman</span>
        </div>
      </div>
    );
  }

  return (
    <div id="password" className={`scroll-mt-24 bg-card border border-border rounded-xl ${standalone ? "p-4" : "p-6"}`}>
      <div className="mb-5">
        {!standalone && <h3 className="text-base font-medium text-foreground">Keamanan Akun</h3>}
        <p className="text-xs text-muted-foreground mt-0.5">Password baru minimal 6 karakter.</p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        {/* Current Password */}
        <div>
          <label htmlFor="profile-currentPassword" className="block text-xs font-medium text-muted-foreground mb-1.5 uppercase tracking-wider">
            Password Saat Ini
          </label>
          <div className="relative">
            <input
              type={showCurrent ? "text" : "password"}
              autoComplete="current-password"
              id="profile-currentPassword"
              {...register("currentPassword")}
              className="w-full px-4 py-2.5 pr-10 bg-background border border-border rounded-lg text-foreground text-sm outline-none focus:border-primary/50 transition-colors"
              placeholder="••••••••"
              autoFocus
            />
            <button
              type="button"
              aria-label={showCurrent ? "Sembunyikan password saat ini" : "Tampilkan password saat ini"}
              onClick={() => setShowCurrent((v) => !v)}
              className="absolute right-0 top-1/2 flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-muted-foreground transition-colors"
            >
              {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          {errors.currentPassword && <p className="text-xs text-destructive mt-1">{errors.currentPassword.message}</p>}
        </div>

        {/* New Password */}
        <div>
          <label htmlFor="profile-newPassword" className="block text-xs font-medium text-muted-foreground mb-1.5 uppercase tracking-wider">
            Password Baru
          </label>
          <div className="relative">
            <input
              type={showNew ? "text" : "password"}
              autoComplete="new-password"
              id="profile-newPassword"
              {...register("newPassword")}
              className="w-full px-4 py-2.5 pr-10 bg-background border border-border rounded-lg text-foreground text-sm outline-none focus:border-primary/50 transition-colors"
              placeholder="Min. 6 karakter"
            />
            <button
              type="button"
              aria-label={showNew ? "Sembunyikan password baru" : "Tampilkan password baru"}
              onClick={() => setShowNew((v) => !v)}
              className="absolute right-0 top-1/2 flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-muted-foreground transition-colors"
            >
              {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          {errors.newPassword && <p className="text-xs text-destructive mt-1">{errors.newPassword.message}</p>}
        </div>

        {/* Confirm Password */}
        <div>
          <label htmlFor="profile-confirmPassword" className="block text-xs font-medium text-muted-foreground mb-1.5 uppercase tracking-wider">
            Konfirmasi Password
          </label>
          <div className="relative">
            <input
              type={showConfirm ? "text" : "password"}
              autoComplete="new-password"
              id="profile-confirmPassword"
              {...register("confirmPassword")}
              className={[
                "w-full px-4 py-2.5 pr-10 bg-muted border rounded-lg text-foreground text-sm outline-none transition-colors",
                errors.confirmPassword
                  ? "border-destructive/50 focus:border-destructive"
                  : "border-border focus:border-primary/50",
              ].join(" ")}
              placeholder="Ulangi password baru"
            />
            <button
              type="button"
              aria-label={showConfirm ? "Sembunyikan konfirmasi password" : "Tampilkan konfirmasi password"}
              onClick={() => setShowConfirm((v) => !v)}
              className="absolute right-0 top-1/2 flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-muted-foreground transition-colors"
            >
              {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          {errors.confirmPassword && <p className="text-xs text-destructive mt-1">{errors.confirmPassword.message}</p>}
        </div>

        {/* Strength indicator */}
        {newPasswordValue.length > 0 && (
          <div className="space-y-1">
            <div className="flex gap-1">
              {[1, 2, 3, 4].map((level) => (
                <div
                  key={level}
                  className={[
                    "h-1 flex-1 rounded-full transition-colors",
                    newPasswordValue.length >= level * 3
                      ? level <= 1
                        ? "bg-destructive"
                        : level <= 2
                        ? "bg-primary"
                        : level <= 3
                        ? "bg-warning"
                        : "bg-success"
                      : "bg-white/10",
                  ].join(" ")}
                />
              ))}
            </div>
            <p className="text-[10px] text-muted-foreground">
              {newPasswordValue.length < 6
                ? "Terlalu pendek"
                : newPasswordValue.length < 9
                ? "Sedang"
                : newPasswordValue.length < 12
                ? "Kuat"
                : "Sangat kuat"}
            </p>
          </div>
        )}

        <div className="flex gap-2 justify-end pt-1">
          <button
            type="button"
            onClick={() => {
              if(onCancel){onCancel();return;}
              setIsEditing(false);
              reset();
            }}
            disabled={isPending}
            className="flex min-h-11 items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground hover:text-muted-foreground rounded-lg border border-border hover:border-border transition-colors"
          >
            <X className="w-3 h-3" />
            Batal
          </button>
          <button
            type="submit"
            disabled={isPending || !isValid}
            className="flex min-h-11 items-center gap-1.5 px-4 py-1.5 text-sm bg-primary text-primary-foreground font-medium rounded-lg hover:bg-primary transition-colors disabled:opacity-60"
          >
            {isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Lock className="w-3 h-3" />}
            Simpan password
          </button>
        </div>
      </form>
    </div>
  );
}
