import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

export const badgeVariants = cva(
  "inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold tracking-tight tabular-nums transition-colors",
  {
    variants: {
      variant: {
        default: "border-white/10 bg-white/5 text-foreground/85",
        success:
          "border-emerald-500/35 bg-emerald-500/10 text-emerald-200 tracking-normal",
        warn: "border-amber-400/35 bg-amber-500/15 text-amber-100 tracking-normal",
        danger:
          "border-rose-500/35 bg-rose-500/15 text-rose-100 tracking-normal",
        neutral: "border-white/10 bg-black/35 text-muted-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps): React.ReactElement {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge };
