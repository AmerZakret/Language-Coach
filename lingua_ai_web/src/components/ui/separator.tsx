import type { ComponentProps } from "react";
import { cn } from "../../design/classes";

export function Separator({ className, label, ...props }: ComponentProps<"div"> & { label?: string }) {
  if (!label) return <div {...props} role="separator" data-slot="separator" className={cn("lugani-separator", className)} />;
  return <div {...props} data-slot="separator" className={cn("lugani-separator lugani-separator-label", className)}>
    <span aria-hidden="true" /><span>{label}</span><span aria-hidden="true" />
  </div>;
}
