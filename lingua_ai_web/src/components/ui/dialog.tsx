import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "motion/react";
import type { ComponentProps } from "react";
import { cn } from "../../design/classes";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";

export function Dialog(props: ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root {...props} />;
}
export function DialogTrigger(props: ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger {...props} />;
}
export function DialogClose(props: ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close {...props} />;
}
export function DialogTitle(props: ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title {...props} />;
}
export function DialogDescription(props: ComponentProps<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description {...props} />;
}

export function DialogContent({ open, children, presentation = "dialog", className, ...props }:
  ComponentProps<typeof DialogPrimitive.Content> & { open: boolean; presentation?: "dialog" | "sheet" }) {
  const reduced = useLuganiMotion();
  const sheet = presentation === "sheet";
  const hidden = { opacity: 0, y: sheet ? 20 : 7, scale: sheet ? 1 : 0.985 };
  return <AnimatePresence>
    {open && <DialogPrimitive.Portal forceMount key={presentation}>
      <DialogPrimitive.Overlay forceMount asChild>
        <motion.div className="lugani-dialog-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={reduced ? settled : luganiMotion.component} />
      </DialogPrimitive.Overlay>
      <div className={`lugani-dialog-layer lugani-dialog-layer-${presentation}`}>
        <DialogPrimitive.Content {...props} forceMount asChild>
          <motion.section className={cn("lugani-dialog-content", className)} data-slot={`${presentation}-content`}
            initial={reduced ? false : hidden} animate={{ opacity: 1, y: 0, scale: 1 }} exit={hidden}
            transition={reduced ? settled : luganiMotion.component}>{children}</motion.section>
        </DialogPrimitive.Content>
      </div>
    </DialogPrimitive.Portal>}
  </AnimatePresence>;
}
