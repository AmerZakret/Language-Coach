import type { ComponentProps } from "react";
import { cn } from "../../design/classes";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input {...props} data-slot="input" className={cn("form-input", className)} />;
}
