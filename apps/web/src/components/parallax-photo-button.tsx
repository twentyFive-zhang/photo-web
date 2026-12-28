"use client";

import { Sparkles } from "lucide-react";
import { useState } from "react";
import { ParallaxViewer } from "@/components/parallax-viewer";

/** 照片详情页的「视差渲染」入口按钮（按钮 + 全屏查看器）。 */
export function ParallaxPhotoButton({
  src,
  depthSrc,
  alt,
}: {
  src: string;
  depthSrc: string;
  alt: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        aria-label="视差渲染"
        className="rounded-full border border-neutral-800 p-2 text-neutral-300 transition-colors hover:border-neutral-500 hover:text-neutral-100"
        onClick={() => setOpen(true)}
        title="视差渲染"
        type="button"
      >
        <Sparkles size={15} />
      </button>
      {open && (
        <ParallaxViewer
          alt={alt}
          depthSrc={depthSrc}
          onClose={() => setOpen(false)}
          src={src}
        />
      )}
    </>
  );
}
