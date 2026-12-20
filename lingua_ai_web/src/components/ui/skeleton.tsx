import type { ComponentProps } from "react";
import { cn } from "../../design/classes";

export function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return <div {...props} className={cn("lugani-skeleton", className)} data-slot="skeleton" aria-hidden="true" />;
}
