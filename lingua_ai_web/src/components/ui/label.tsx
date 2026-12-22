import type { ComponentProps } from "react";
import { cn } from "../../design/classes";

export function Label({ className, ...props }: ComponentProps<"label">) {
  return <label {...props} data-slot="label" className={cn("lugani-label", className)} />;
}
