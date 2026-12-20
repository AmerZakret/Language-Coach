import * as MenuPrimitive from "@radix-ui/react-dropdown-menu";
import { AnimatePresence, motion } from "motion/react";
import type { ComponentProps } from "react";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";

export function DropdownMenu(props: ComponentProps<typeof MenuPrimitive.Root>) {
  return <MenuPrimitive.Root {...props} />;
}
export function DropdownMenuTrigger(props: ComponentProps<typeof MenuPrimitive.Trigger>) {
  return <MenuPrimitive.Trigger {...props} />;
}
export function DropdownMenuItem(props: ComponentProps<typeof MenuPrimitive.Item>) {
  return <MenuPrimitive.Item {...props} />;
}

export function DropdownMenuContent({ open, children, ...props }: ComponentProps<typeof MenuPrimitive.Content> & { open: boolean }) {
  const reduced = useLuganiMotion();
  return <AnimatePresence>
    {open && <MenuPrimitive.Portal forceMount key="account-menu">
      <MenuPrimitive.Content {...props} align="end" sideOffset={8} collisionPadding={8} forceMount asChild>
        <motion.div className="lugani-avatar-menu" data-slot="dropdown-menu-content"
          initial={reduced ? false : { opacity: 0, y: -4, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -3 }}
          transition={reduced ? settled : luganiMotion.component}>{children}</motion.div>
      </MenuPrimitive.Content>
    </MenuPrimitive.Portal>}
  </AnimatePresence>;
}
