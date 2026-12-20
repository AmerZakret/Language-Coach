import { Slot } from "@radix-ui/react-slot";
import { cva } from "class-variance-authority";
import { motion } from "motion/react";
import type { ComponentProps } from "react";
import { cn } from "../../design/classes";
import { luganiMotion, pressScale, useLuganiMotion } from "../../design/motion";

const variants = cva("lugani-control", {
  variants: {
    variant: {
      default: "lugani-action",
      outline: "lugani-action lugani-action-outline",
      ghost: "lugani-icon-button",
      danger: "lugani-action lugani-action-danger",
      plain: "",
    },
  },
  defaultVariants: { variant: "default" },
});
const MotionSlot = motion.create(Slot);

export function Button({ asChild = false, variant, className, type, disabled, ...props }:
  Omit<ComponentProps<typeof motion.button>, "as"> & {
    asChild?: boolean;
    variant?: "default" | "outline" | "ghost" | "danger" | "plain";
  }) {
  const reduced = useLuganiMotion();
  const control = {
    ...props,
    "data-slot": "button",
    className: cn(variants({ variant }), className),
    whileTap: reduced || disabled ? undefined : pressScale,
    transition: luganiMotion.press,
  };
  if (asChild) return <MotionSlot {...control as ComponentProps<typeof MotionSlot>} />;
  return <motion.button {...control} type={type ?? "button"} disabled={disabled} />;
}
