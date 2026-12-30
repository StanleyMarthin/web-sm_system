"use client";

import { useRef, useState } from "react";
import NextImage from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Camera,
  CheckCircle2,
  Mail,
  User,
  Loader2,
  AlertCircle,
  Lock,
  Building2,
  BadgeCheck,
  Pencil,
  Eye,
  X,
} from "lucide-react";
import type { AuthUser } from "@smsystem/contracts/auth";
import { getApiBaseUrl } from "@/shared/api/config/config";
import { ProfileEmailForm } from "./forms/profile-email-form";
import { ProfilePasswordForm } from "./forms/profile-password-form";
import { MobileProfileActions } from "./mobile-profile-actions";

// ──────────────────────────────────────────────
// Toast
// ──────────────────────────────────────────────
function Toast({ type, message }: { type: "success" | "error"; message: string }) {
  const Icon = type === "success" ? CheckCircle2 : AlertCircle;
  return (
    <div
      className={`flex items-center gap-3 px-4 py-3 border rounded-lg text-sm ${type === "success" ? "bg-success/10 border-success/30 text-success" : "bg-destructive/10 border-destructive/30 text-destructive"}`}
    >
      <Icon className="w-4 h-4 shrink-0" />
      {message}
    </div>
  );
}

// ──────────────────────────────────────────────
// Field display
// ──────────────────────────────────────────────
function InfoField({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <label className="block text-xs font-medium text-muted-foreground mb-1.5 uppercase tracking-wider">
        {label}
      </label>
      <div className="px-4 py-2.5 bg-background border border-border rounded-lg text-foreground text-sm">
        {value || <span className="text-muted-foreground italic">—</span>}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────
// Main component
// ──────────────────────────────────────────────
export function ProfileShell({ user, apiBase = getApiBaseUrl(), csrfToken, mobileView }: { user: AuthUser; apiBase?: string; csrfToken?: string; mobileView?: "overview" | "edit" | "password" }) {
  const router = useRouter();

  // ── Avatar state ──
  const [photoUrl, setPhotoUrl] = useState<string | null>(user?.photoUrl || null);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Toast state ──
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string; view?: typeof mobileView } | null>(null);

  function showToast(type: "success" | "error", message: string) {
    setToast({ type, message, view: mobileView });
    if (type === "success") router.refresh();
    setTimeout(() => setToast(null), 4000);
  }

  // ── Compress image ──
  async function compressImage(file: File, maxPx = 512, quality = 0.82): Promise<Blob> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const objectUrl = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, maxPx / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(objectUrl);
        canvas.toBlob(
          (blob) => {
            if (!blob) { reject(new Error("Gagal mengkompresi gambar")); return; }
            resolve(blob);
          },
          "image/jpeg",
          quality,
        );
      };
      img.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error("Gambar tidak valid")); };
      img.src = objectUrl;
    });
  }

  // ── Avatar upload ──
  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = "";
    setIsUploading(true);
    try {
      const blob = await compressImage(file);
      const formData = new FormData();
      formData.append("file", blob, "avatar.jpg");
      const res = await fetch(`${apiBase}/api/profile/avatar/upload`, {
        method: "POST",
        credentials: "include",
        ...(csrfToken ? { headers: { "x-profile-csrf": csrfToken } } : {}),
        body: formData,
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.message || "Gagal upload foto");
      setPhotoUrl(`${data.data.photoUrl}?t=${Date.now()}`);
      showToast("success", "Foto profil berhasil diperbarui!");
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : "Terjadi kesalahan saat upload");
    } finally {
      setIsUploading(false);
    }
  }

  if (mobileView) {
    const overview = mobileView === "overview";
    const back = () => router.replace("/mobile/profile");
    const saved = (message: string) => {
      showToast("success", message);
      router.replace("/mobile/profile");
    };
    return (
      <main className="mx-auto w-full max-w-lg space-y-5 p-4 text-foreground sm:p-6">
        {toast && (overview || toast.view === mobileView) && <div role="status"><Toast type={toast.type} message={toast.message} /></div>}
        {mobileView !== "password" && (
          <section className="flex min-w-0 flex-col items-center gap-3 py-3">
            <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-full border border-border bg-muted">
              {photoUrl ? <NextImage src={photoUrl} alt={overview ? user.fullName : "Foto profil"} fill sizes="80px" className="object-cover" /> : <User className="m-5 h-10 w-10 text-muted-foreground" />}
            </div>
            {overview ? <h1 className="w-full break-words text-center text-lg font-semibold">{user.fullName}</h1> : (
              <>
                <button type="button" disabled={isUploading} onClick={() => fileInputRef.current?.click()}
                  className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-4 text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60">
                  {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
                  {isUploading ? "Menyimpan foto..." : "Ganti foto profil"}
                </button>
                <input type="file" ref={fileInputRef} className="hidden" accept="image/jpeg,image/png,image/webp" onChange={handleFileChange} />
              </>
            )}
          </section>
        )}
        {overview && (
          <>
            <dl className="divide-y divide-border rounded-xl border border-border bg-card px-4">
              {[["ID karyawan",user.employeeId],["Divisi",user.divisionName],["Jabatan",user.grade],["Email",user.email]].map(([label,value]) => (
                <div key={label} className="py-3">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-1 break-words text-sm">{value || "-"}</dd>
                </div>
              ))}
            </dl>
            <nav aria-label="Pengaturan profil" className="divide-y divide-border rounded-xl border border-border bg-card px-4">
              <Link href="/mobile/profile?section=edit" className="flex min-h-12 items-center gap-3 py-3 text-sm focus-visible:outline-2 focus-visible:outline-primary"><Pencil className="h-4 w-4" />Edit profil</Link>
              <Link href="/mobile/profile?section=password" className="flex min-h-12 items-center gap-3 py-3 text-sm focus-visible:outline-2 focus-visible:outline-primary"><Lock className="h-4 w-4" />Ganti password</Link>
            </nav>
          </>
        )}
        {mobileView === "edit" && <ProfileEmailForm key="mobile-email" user={user} apiBase={apiBase} csrfToken={csrfToken} standalone onCancel={back} onSuccess={saved} onError={(msg) => showToast("error",msg)} />}
        {mobileView === "password" && <ProfilePasswordForm key="mobile-password" apiBase={apiBase} csrfToken={csrfToken} standalone onCancel={back} onSuccess={saved} onError={(msg) => showToast("error",msg)} />}
        <MobileProfileActions visible={overview} />
      </main>
    );
  }


  // ──────────────────────────────────────────────
  // Render
  // ──────────────────────────────────────────────
  return (
    <div className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8">
      <div className="max-w-4xl mx-auto space-y-6">

        {/* Header */}
        <div>
          <h1 className="text-2xl font-light text-foreground tracking-wide">My Profile</h1>
          <p className="text-sm text-muted-foreground mt-1">Kelola informasi profil dan akun Anda</p>
        </div>

        {/* Toast */}
        {toast && <Toast type={toast.type} message={toast.message} />}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">

          {/* ── Left: Avatar Card ── */}
          <div className="md:col-span-1 space-y-4">
            <div className="bg-card border border-border rounded-xl p-4 sm:p-6 flex flex-col items-center text-center">

              {/* Avatar */}
              <div
                className="relative group cursor-pointer mb-5"
                onClick={() => !isUploading && fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                aria-label="Ganti foto profil"
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    if (!isUploading) fileInputRef.current?.click();
                  }
                }}
                title="Klik untuk ganti foto"
              >
                <div className="w-28 h-28 rounded-full overflow-hidden bg-white/5 border-2 border-border flex items-center justify-center transition-all group-hover:border-primary/50 relative">
                  {photoUrl ? (
                    <NextImage
                      key={photoUrl}
                      src={photoUrl}
                      alt={user.fullName}
                      fill
                      sizes="112px"
                      className="object-cover"
                    />
                  ) : (
                    <User className="w-10 h-10 text-foreground/20" />
                  )}
                  {isUploading ? (
                    <div className="absolute inset-0 bg-black/70 rounded-full flex flex-col items-center justify-center gap-1">
                      <Loader2 className="w-5 h-5 text-app-accent-ink animate-spin" />
                      <span className="text-[9px] text-muted-foreground">Uploading…</span>
                    </div>
                  ) : (
                    <div className="absolute inset-0 bg-black/50 rounded-full flex flex-col items-center justify-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <Camera className="w-4 h-4 text-foreground" />
                      <span className="text-[9px] text-foreground">Ganti foto</span>
                    </div>
                  )}
                </div>
                <div className="absolute bottom-0.5 right-0.5 w-6 h-6 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-lg ring-2 ring-black">
                  <Camera className="w-3 h-3" />
                </div>
                <input
                  type="file"
                  ref={fileInputRef}
                  className="hidden"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleFileChange}
                />
              </div>

              <h2 className="text-lg font-semibold text-foreground mb-0.5">{user.fullName}</h2>
              <p className="text-xs text-app-accent-ink font-medium mb-0.5">{user.divisionName}</p>
              <p className="text-[10px] text-muted-foreground mb-4">Klik foto untuk mengganti</p>

              <div className="w-full h-px bg-white/[0.06] mb-4" />

              {/* Quick info */}
              <div className="w-full space-y-2.5 text-left">
                <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
                  <BadgeCheck className="w-3.5 h-3.5 shrink-0 text-app-accent-ink/70" />
                  <span className="font-mono">{user.employeeId}</span>
                </div>
                {user.email && (
                  <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
                    <Mail className="w-3.5 h-3.5 shrink-0" />
                    <span className="min-w-0 break-all">{user.email}</span>
                  </div>
                )}
                {user.grade && (
                  <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
                    <Building2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{user.grade}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* ── Right: Info + Forms ── */}
          <div className="md:col-span-2 space-y-4">

            {/* Info karyawan */}
            <div className="bg-card border border-border rounded-xl p-4 sm:p-6">
              <h3 className="text-base font-medium text-foreground mb-5">Informasi Karyawan</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <InfoField label="Nama Lengkap" value={user.fullName} />
                <InfoField label="ID Karyawan" value={user.employeeId} />
                <InfoField label="Divisi" value={user.divisionName} />
                <InfoField label="Grade / Jabatan" value={user.grade} />
              </div>
            </div>

            {/* Edit Email */}
            <ProfileEmailForm
              user={user}
              apiBase={apiBase}
              csrfToken={csrfToken}
              onSuccess={(msg) => showToast("success", msg)}
              onError={(msg) => showToast("error", msg)}
            />

            {/* Change Password */}
            <ProfilePasswordForm
              apiBase={apiBase}
              csrfToken={csrfToken}
              onSuccess={(msg) => showToast("success", msg)}
              onError={(msg) => showToast("error", msg)}
            />

          </div>
        </div>
      </div>
    </div>
  );
}
