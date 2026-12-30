import type { DetailedHTMLProps, HTMLAttributes } from "react";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "img-auto-parallax": DetailedHTMLProps<
        HTMLAttributes<HTMLElement>,
        HTMLElement
      > & {
        src?: string;
        "src-depth"?: string;
        srcset?: string;
        sizes?: string;
        alt?: string;
        width?: number | string;
        height?: number | string;
        loading?: "eager" | "lazy";
        decoding?: "async" | "sync" | "auto";
        strength?: number | string;
        "focus-depth"?: number | string;
        smoothing?: number | string;
        trigger?: string;
        "trigger-target"?: string;
        "trigger-hover-target"?: string;
        "trigger-scroll-target"?: string;
        idle?: string;
        multiplier?: number | string;
        zoom?: string;
        "focus-blur"?: number | string;
        "focus-blur-on"?: string;
        disabled?: boolean | string;
        cutoff?: number | string;
        layer?: "image" | "foreground" | "flat" | "background" | string;
        "cache-model"?: string;
        model?: string;
      };
    }
  }
}
