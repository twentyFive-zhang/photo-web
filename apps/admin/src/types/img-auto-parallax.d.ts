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
        alt?: string;
        strength?: number | string;
        "focus-depth"?: number | string;
        smoothing?: number | string;
        trigger?: string;
        "trigger-target"?: string;
        idle?: string;
        multiplier?: number | string;
        zoom?: string;
        "focus-blur"?: number | string;
        "focus-blur-on"?: string;
        disabled?: boolean | string;
        cutoff?: number | string;
        "cache-model"?: string;
        model?: string;
      };
    }
  }
}
