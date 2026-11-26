"use client";

import { useState } from "react";
import { galleryDriveEmbedUrl, galleryMediaUrl, isDriveUrl } from "../gallery-media";

export function GalleryVideo({ url, title, className }: { url: string; title: string; className: string }) {
  const [failed, setFailed] = useState(false);
  const embed = galleryDriveEmbedUrl(url);
  if (embed) return <iframe src={embed} title={title} allow="autoplay; fullscreen" allowFullScreen referrerPolicy="no-referrer" className={className} />;
  if (failed || isDriveUrl(url)) return (
    <div className={`${className} flex flex-col items-center justify-center gap-3 p-4 text-center text-sm text-white`}>
      <p>Video belum bisa diputar. Buka file untuk melihatnya.</p>
      <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center border border-white/40 px-3 underline">Buka video</a>
    </div>
  );
  return <video aria-label={title} src={galleryMediaUrl(url)} controls playsInline preload="metadata" onError={() => setFailed(true)} className={className} />;
}
