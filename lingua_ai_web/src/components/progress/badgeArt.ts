// Lugani learning-milestone artwork: original premium flat vector shapes on a
// 64 x 64 viewBox. Plain fills only (no filters, gradients, strokes, text or
// raster). Paths use absolute M/L/Q/Z commands so the Flutter painter in
// lingua_ai/lib/widgets/progress/badge_art.dart draws the identical geometry;
// test/progress-insights.test.cjs keeps both copies in sync.

export type BadgeRole = "ring" | "bg" | "main" | "deep" | "light" | "paper";
export type BadgeFamily = "orange" | "yellow" | "teal" | "green" | "blue" | "coral";
export type BadgeShape =
  | { readonly t: "c"; readonly cx: number; readonly cy: number; readonly r: number; readonly f: BadgeRole }
  | { readonly t: "r"; readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly rx: number; readonly f: BadgeRole }
  | { readonly t: "p"; readonly d: string; readonly f: BadgeRole };
export interface BadgeArt { readonly family: BadgeFamily; readonly shapes: readonly BadgeShape[] }

const c = (cx: number, cy: number, r: number, f: BadgeRole): BadgeShape => ({ t: "c", cx, cy, r, f });
const r = (x: number, y: number, w: number, h: number, rx: number, f: BadgeRole): BadgeShape => ({ t: "r", x, y, w, h, rx, f });
const p = (d: string, f: BadgeRole): BadgeShape => ({ t: "p", d, f });

export const BADGE_ART: Readonly<Record<string, BadgeArt>> = {
  first_steps: { family: "orange", shapes: [
    p("M10 44 Q32 34 54 44 L54 50 Q32 60 10 50 Z", "light"),
    r(24, 16, 3, 27, 1.5, "deep"),
    p("M27 17 L44 21 Q40 25 44 29 L27 31 Z", "main"),
    c(25.5, 43, 3.2, "deep"),
  ] },
  bookworm: { family: "coral", shapes: [
    r(17, 38, 30, 8, 2, "main"), r(20, 40.5, 25, 3, 1.5, "paper"),
    r(20, 30, 26, 8, 2, "deep"), r(23, 32.5, 21, 3, 1.5, "paper"),
    p("M17 28 Q24 21 32 25.5 Q40 21 47 28 L47 30.5 Q40 25 32 29.5 Q24 25 17 30.5 Z", "main"),
    p("M19.5 27 Q25 22.6 31.3 25.8 L31.3 28 Q25 25 19.5 28.7 Z", "paper"),
    p("M44.5 27 Q39 22.6 32.7 25.8 L32.7 28 Q39 25 44.5 28.7 Z", "paper"),
  ] },
  knowledge_builder: { family: "green", shapes: [
    r(19, 40, 12.5, 10, 2, "main"), r(32.5, 40, 12.5, 10, 2, "deep"),
    r(25.75, 29.5, 12.5, 10, 2, "light"),
    r(31, 17, 2, 13, 1, "deep"),
    p("M32 23 Q23.5 22 22.5 15 Q30.5 15 32 23 Z", "main"),
    p("M32 20 Q39.5 19 42.5 12 Q33.5 12 32 20 Z", "light"),
  ] },
  consistent_learner: { family: "teal", shapes: [
    r(17, 19, 30, 29, 4, "paper"),
    r(17, 19, 30, 9, 4, "main"), r(17, 23, 30, 5, 0, "main"),
    r(23, 15, 3, 8, 1.5, "deep"), r(38, 15, 3, 8, 1.5, "deep"),
    p("M24 36.5 L29.5 42 L40.5 31 L43 33.5 L29.5 47 L21.5 39 Z", "main"),
  ] },
  word_collector: { family: "yellow", shapes: [
    r(15, 19, 24, 18, 3, "light"),
    r(20, 24, 24, 18, 3, "main"),
    r(25, 29, 24, 18, 3, "paper"),
    r(29, 34, 12, 3, 1.5, "deep"),
    r(29, 39.5, 16, 2.5, 1.25, "main"),
  ] },
  memory_keeper: { family: "blue", shapes: [
    r(18, 17, 28, 21, 4, "main"),
    r(23, 23, 14, 3, 1.5, "paper"),
    r(23, 29, 18, 3, 1.5, "light"),
    p("M20 43 Q32 52 44 43 L41.5 41 L49 39.5 L47.5 47 L45.5 45.5 Q32 56 18.5 45.5 Z", "deep"),
  ] },
  goal_achiever: { family: "coral", shapes: [
    c(30, 35, 15, "main"), c(30, 35, 10.5, "paper"), c(30, 35, 6, "main"), c(30, 35, 2.5, "paper"),
    p("M29.6 35.4 L44.6 20.4 L46.4 22.2 L31.4 37.2 Z", "deep"),
    p("M43 20 L44.5 13 L47 16.5 L51 17.5 L46 21.5 Z", "light"),
  ] },
  course_explorer: { family: "teal", shapes: [
    p("M15 23 L26 19 L26 45 L15 49 Z", "light"),
    p("M26 19 L38 23 L38 49 L26 45 Z", "paper"),
    p("M38 23 L49 19 L49 45 L38 49 Z", "light"),
    c(20, 41, 1.6, "deep"), c(25, 37, 1.6, "deep"), c(30, 34.5, 1.6, "deep"),
    p("M36 14 Q43 14 43 21 Q43 26 36 33 Q29 26 29 21 Q29 14 36 14 Z", "main"),
    c(36, 21, 2.8, "paper"),
  ] },
  dedicated_learner: { family: "yellow", shapes: [
    p("M24 38 L20 52 L25.5 49.5 L28.5 54 L31 40 Z", "deep"),
    p("M40 38 L44 52 L38.5 49.5 L35.5 54 L33 40 Z", "deep"),
    p("M32.0 14.5 L35.3 17.8 L39.8 16.6 L40.9 21.1 L45.4 22.3 L44.2 26.7 L47.5 30.0 L44.2 33.3 L45.4 37.8 L40.9 38.9 L39.8 43.4 L35.3 42.2 L32.0 45.5 L28.7 42.2 L24.3 43.4 L23.1 38.9 L18.6 37.8 L19.8 33.3 L16.5 30.0 L19.8 26.7 L18.6 22.3 L23.1 21.1 L24.2 16.6 L28.7 17.8 Z", "main"),
    c(32, 30, 10, "light"), c(32, 30, 6.5, "paper"),
  ] },
};

type Palette = Record<BadgeRole, string>;
// Tuned against --l-surface in each theme; "locked" stays recognisable.
export const BADGE_PALETTES: Readonly<Record<"light" | "dark", Readonly<Record<BadgeFamily | "locked", Palette>>>> = {
  light: {
    orange: { ring: "#ffd3b0", bg: "#ffeadb", main: "#ff8029", deep: "#a64609", light: "#ffb37a", paper: "#fffaf3" },
    yellow: { ring: "#ffe2a0", bg: "#fff2d3", main: "#f0b03a", deep: "#8a5d0c", light: "#ffd77d", paper: "#fffaf3" },
    teal: { ring: "#b9e2de", bg: "#dff2f0", main: "#2f9c94", deep: "#1b625c", light: "#86d2ca", paper: "#fffaf3" },
    green: { ring: "#c6e2bf", bg: "#e4f1e2", main: "#5f9e4f", deep: "#35602a", light: "#a4ca91", paper: "#fffaf3" },
    blue: { ring: "#c9daf2", bg: "#e6eefa", main: "#4f7fc0", deep: "#2b4f83", light: "#9dbbe6", paper: "#fffaf3" },
    coral: { ring: "#ffc8bc", bg: "#ffe6e0", main: "#e5654e", deep: "#9c3a2a", light: "#ffa391", paper: "#fffaf3" },
    locked: { ring: "#e4d9cd", bg: "#f5eee6", main: "#b9aca0", deep: "#8c7d71", light: "#d8cdc2", paper: "#fdf9f4" },
  },
  dark: {
    orange: { ring: "#5a3a24", bg: "#3a2a20", main: "#ff913e", deep: "#ffd2ae", light: "#c4672a", paper: "#fff6ec" },
    yellow: { ring: "#5a4723", bg: "#3b3120", main: "#f5bf52", deep: "#ffe6ad", light: "#b98a2c", paper: "#fff6ec" },
    teal: { ring: "#25524e", bg: "#1f3735", main: "#4fbdb3", deep: "#c4efe9", light: "#2b8179", paper: "#fff6ec" },
    green: { ring: "#3a5230", bg: "#263424", main: "#8cc07a", deep: "#e4f3d7", light: "#5b8a4b", paper: "#fff6ec" },
    blue: { ring: "#304a6e", bg: "#222f40", main: "#7aa5e0", deep: "#d7e5f8", light: "#456fa8", paper: "#fff6ec" },
    coral: { ring: "#6a3a31", bg: "#3d2623", main: "#f2826e", deep: "#ffd6cd", light: "#b4523f", paper: "#fff6ec" },
    locked: { ring: "#444446", bg: "#2e2f31", main: "#8a8681", deep: "#c2bdb7", light: "#5f5d5a", paper: "#a7a29c" },
  },
};
