import type { CSSProperties } from "react";

export type LuganiIconName = "house" | "book-open" | "cards" | "pencil-line" | "microphone" |
  "chat-circle-dots" | "users-three" | "user" | "gear" | "sidebar" | "caret-left" |
  "caret-down" | "check" | "lock-simple" | "play" | "target" | "flame" | "arrow-right" |
  "sun" | "moon" | "globe" | "speaker-high" | "bookmark-simple" | "trophy" | "lightning" | "x";

export function LuganiIcon({ name, className = "" }: { name: LuganiIconName; className?: string }) {
  return <span aria-hidden="true" className={`lugani-icon ${className}`}
    style={{ "--icon-image": `url('/assets/lugani/icons/${name}.svg')` } as CSSProperties} />;
}
