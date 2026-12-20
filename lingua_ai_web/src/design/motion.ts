import { createContext, useContext, useSyncExternalStore } from "react";
import type { Transition } from "motion/react";

const ease = [0.22, 0.72, 0.2, 1] as const;
export const luganiMotion = {
  press: { duration: 0.11, ease },
  hover: { duration: 0.17, ease },
  component: { duration: 0.22, ease },
  disclosure: { duration: 0.25, ease },
  page: { duration: 0.26, ease },
  celebration: { duration: 0.48, ease },
} satisfies Record<string, Transition>;

export const settled = { duration: 0 };
export const pressScale = { scale: 0.975 };
export const LuganiReducedMotion = createContext(false);

export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    notify => {
      const media = window.matchMedia(query);
      media.addEventListener("change", notify);
      return () => media.removeEventListener("change", notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

export function useLuganiMotion() {
  return useContext(LuganiReducedMotion);
}
