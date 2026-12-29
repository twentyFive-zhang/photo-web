"use client";

import { Sparkles } from "lucide-react";
import { useState } from "react";
import {
  PhotoZoomViewer,
  type ZoomPhoto,
} from "@/components/photo-zoom-viewer";
import type { ParallaxParams } from "@/lib/parallax";
import { useParallaxEffectPreference } from "@/lib/parallax-preference";

/** 照片详情页的「视差渲染」入口按钮（按钮 + 单张 Zoom 查看器）。 */
export function ParallaxPhotoButton({
  src,
  depthSrc,
  alt,
  params,
  title,
  exif,
  caption,
  width,
  height,
}: {
  src: string;
  depthSrc: string;
  alt: string;
  params?: ParallaxParams | null;
  title?: string | null;
  exif?: string | null;
  caption?: string | null;
  width?: number;
  height?: number;
}) {
  const [open, setOpen] = useState(false);
  const { effectEnabled, ready, setEffectEnabled } =
    useParallaxEffectPreference();

  const photo: ZoomPhoto = {
    publicId: "detail",
    src,
    depthSrc,
    alt,
    parallax: params ?? null,
    title,
    exif,
    caption,
    width,
    height,
  };

  return (
    <>
      <button
        aria-label="视差渲染"
        className="rounded-full border border-neutral-800 p-2 text-neutral-300 transition-colors hover:border-neutral-500 hover:text-neutral-100"
        onClick={(event) => {
          event.currentTarget.focus();
          setOpen(true);
        }}
        title="视差渲染"
        type="button"
      >
        <Sparkles size={15} />
      </button>
      {open && (
        <PhotoZoomViewer
          effectEnabled={effectEnabled}
          initialIndex={0}
          onClose={() => setOpen(false)}
          onEffectEnabledChange={setEffectEnabled}
          photos={[photo]}
          ready={ready}
        />
      )}
    </>
  );
}
