import type { ComponentProps } from "react";
import { Link } from "react-router-dom";
import { motion } from "motion/react";
import { luganiMotion, pressScale, settled, useLuganiMotion } from "../../design/motion";

const MotionLink = motion.create(Link);

export function Card(props: ComponentProps<"section">) {
  return <section data-slot="card" {...props} />;
}

export function CardLink(props: ComponentProps<typeof MotionLink>) {
  const reduced = useLuganiMotion();
  return <MotionLink {...props} data-slot="card-link"
    whileHover={reduced ? undefined : { y: -2, boxShadow: "var(--l-hover-elevation)" }}
    whileTap={reduced ? undefined : pressScale}
    transition={reduced ? settled : luganiMotion.hover} />;
}
