import * as AvatarPrimitive from "@radix-ui/react-avatar";
import type { ReactNode } from "react";

export function Avatar({ children }: { children: ReactNode }) {
  return <AvatarPrimitive.Root asChild data-slot="avatar">
    <span className="lugani-avatar-content"><AvatarPrimitive.Fallback asChild>
      <span aria-hidden="true">{children}</span>
    </AvatarPrimitive.Fallback></span>
  </AvatarPrimitive.Root>;
}
