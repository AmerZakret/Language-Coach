import * as SwitchPrimitive from "@radix-ui/react-switch";
import type { ComponentProps } from "react";

export function Switch(props: ComponentProps<typeof SwitchPrimitive.Root>) {
  return <SwitchPrimitive.Root {...props} data-slot="switch" className="lugani-switch">
    <SwitchPrimitive.Thumb data-slot="switch-thumb" className="lugani-switch-thumb" />
  </SwitchPrimitive.Root>;
}
