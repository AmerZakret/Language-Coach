import * as ProgressPrimitive from "@radix-ui/react-progress";
import { motion } from "motion/react";
import type { ComponentProps } from "react";
import { cn } from "../../design/classes";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";

export function Progress({ value = 0, max = 100, className, ...props }: ComponentProps<typeof ProgressPrimitive.Root>) {
  const reduced = useLuganiMotion();
  const percentage = Math.min(100, Math.max(0, 100 * (value ?? 0) / max));
  return <ProgressPrimitive.Root {...props} value={value} max={max} data-slot="progress"
    className={cn("lugani-progress", className)}>
    <ProgressPrimitive.Indicator asChild>
      <motion.span data-slot="progress-indicator" initial={false}
        animate={{ inlineSize: `${percentage}%` }}
        transition={reduced ? settled : luganiMotion.disclosure} />
    </ProgressPrimitive.Indicator>
  </ProgressPrimitive.Root>;
}
