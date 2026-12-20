import { useEffect } from "react";
import type { ReactNode } from "react";
import { motion, MotionConfig, useAnimate } from "motion/react";
import { useLocation, useNavigationType } from "react-router-dom";
import { useSound } from "../context/SoundContext";
import { LuganiReducedMotion, luganiMotion, useLuganiMotion, useMediaQuery } from "./motion";

export function MotionBoundary({ children }: { children: ReactNode }) {
  const systemReduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const { reducedMotion } = useSound();
  const reduced = systemReduced || reducedMotion;
  return <LuganiReducedMotion.Provider value={reduced}>
    <MotionConfig reducedMotion={reduced ? "always" : "never"} transition={luganiMotion.component}>{children}</MotionConfig>
  </LuganiReducedMotion.Provider>;
}

export function RouteMotion({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const reduced = useLuganiMotion();
  const [scope, animate] = useAnimate<HTMLDivElement>();
  useEffect(() => {
    const frame = scope.current;
    if (!frame || reduced || navigationType === "POP") return;
    const transition = animate(frame, { opacity: [0.78, 1], y: [5, 0] }, luganiMotion.page);
    return () => {
      transition.stop();
      frame.style.removeProperty("opacity");
      frame.style.removeProperty("transform");
    };
  }, [pathname, navigationType, reduced, animate, scope]);

  return <div ref={scope} data-motion="route">{children}</div>;
}

export function FeedbackMessage({ children, tone = "success", className }: {
  children: ReactNode;
  tone?: "success" | "error";
  className?: string;
}) {
  const reduced = useLuganiMotion();
  return <motion.span className={className} role={tone === "error" ? "alert" : "status"}
    initial={reduced ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}
    transition={reduced ? { duration: 0 } : luganiMotion.component} data-motion="feedback">{children}</motion.span>;
}
