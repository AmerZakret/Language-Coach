import * as AccordionPrimitive from "@radix-ui/react-accordion";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import type { ComponentProps, ReactNode } from "react";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";

export function Accordion(props: ComponentProps<typeof AccordionPrimitive.Root>) {
  return <AccordionPrimitive.Root {...props} />;
}
export function AccordionItem(props: ComponentProps<typeof AccordionPrimitive.Item>) {
  return <AccordionPrimitive.Item {...props} />;
}
export function AccordionHeader(props: ComponentProps<typeof AccordionPrimitive.Header>) {
  return <AccordionPrimitive.Header {...props} />;
}
export function AccordionTrigger(props: ComponentProps<typeof AccordionPrimitive.Trigger>) {
  return <AccordionPrimitive.Trigger {...props} />;
}

function AccordionFrame({ children, ...props }: ComponentProps<typeof motion.div>) {
  const present = useIsPresent();
  return <motion.div {...props} inert={!present} aria-hidden={present ? undefined : true}>{children}</motion.div>;
}

export function AccordionContent({ open, children }: { open: boolean; children: ReactNode }) {
  const reduced = useLuganiMotion();
  return <AnimatePresence initial={false}>
    {open && <AccordionPrimitive.Content forceMount asChild key="panel">
      <AccordionFrame className="lugani-unit-panel" data-slot="accordion-content"
        initial={reduced ? false : { height: 0, opacity: 0 }}
        animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }}
        transition={reduced ? settled : luganiMotion.disclosure}>{children}</AccordionFrame>
    </AccordionPrimitive.Content>}
  </AnimatePresence>;
}
