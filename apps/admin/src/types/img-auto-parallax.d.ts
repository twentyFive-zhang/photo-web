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
        cutoff?: number | string;
        "cache-model"?: string;
        model?: string;
      };
    }
  }
}
