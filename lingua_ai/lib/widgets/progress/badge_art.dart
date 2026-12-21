// Lugani learning-milestone artwork for Flutter. Generated from, and kept
// identical to, lingua_ai_web/src/components/progress/badgeArt.ts (checked by
// lingua_ai_web/test/progress-insights.test.cjs). Premium flat vector: plain
// fills on a 64 x 64 canvas, no gradients, filters, text or raster images.
import 'package:flutter/material.dart';

enum BadgeRole { ring, bg, main, deep, light, paper }

sealed class BadgeShape {
  const BadgeShape(this.role);
  final BadgeRole role;
}

class BadgeCircle extends BadgeShape {
  const BadgeCircle(this.cx, this.cy, this.r, super.role);
  final double cx, cy, r;
}

class BadgeRect extends BadgeShape {
  const BadgeRect(this.x, this.y, this.w, this.h, this.rx, super.role);
  final double x, y, w, h, rx;
}

class BadgePath extends BadgeShape {
  const BadgePath(this.d, super.role);
  final String d;
}

typedef BadgeArt = ({String family, List<BadgeShape> shapes});

// dart format off
const badgeArt = <String, BadgeArt>{
  'first_steps': (family: 'orange', shapes: [
    BadgePath('M10 44 Q32 34 54 44 L54 50 Q32 60 10 50 Z', BadgeRole.light),
    BadgeRect(24.0, 16.0, 3.0, 27.0, 1.5, BadgeRole.deep),
    BadgePath('M27 17 L44 21 Q40 25 44 29 L27 31 Z', BadgeRole.main),
    BadgeCircle(25.5, 43.0, 3.2, BadgeRole.deep),
  ]),
  'bookworm': (family: 'coral', shapes: [
    BadgeRect(17.0, 38.0, 30.0, 8.0, 2.0, BadgeRole.main),
    BadgeRect(20.0, 40.5, 25.0, 3.0, 1.5, BadgeRole.paper),
    BadgeRect(20.0, 30.0, 26.0, 8.0, 2.0, BadgeRole.deep),
    BadgeRect(23.0, 32.5, 21.0, 3.0, 1.5, BadgeRole.paper),
    BadgePath('M17 28 Q24 21 32 25.5 Q40 21 47 28 L47 30.5 Q40 25 32 29.5 Q24 25 17 30.5 Z', BadgeRole.main),
    BadgePath('M19.5 27 Q25 22.6 31.3 25.8 L31.3 28 Q25 25 19.5 28.7 Z', BadgeRole.paper),
    BadgePath('M44.5 27 Q39 22.6 32.7 25.8 L32.7 28 Q39 25 44.5 28.7 Z', BadgeRole.paper),
  ]),
  'knowledge_builder': (family: 'green', shapes: [
    BadgeRect(19.0, 40.0, 12.5, 10.0, 2.0, BadgeRole.main),
    BadgeRect(32.5, 40.0, 12.5, 10.0, 2.0, BadgeRole.deep),
    BadgeRect(25.75, 29.5, 12.5, 10.0, 2.0, BadgeRole.light),
    BadgeRect(31.0, 17.0, 2.0, 13.0, 1.0, BadgeRole.deep),
    BadgePath('M32 23 Q23.5 22 22.5 15 Q30.5 15 32 23 Z', BadgeRole.main),
    BadgePath('M32 20 Q39.5 19 42.5 12 Q33.5 12 32 20 Z', BadgeRole.light),
  ]),
  'consistent_learner': (family: 'teal', shapes: [
    BadgeRect(17.0, 19.0, 30.0, 29.0, 4.0, BadgeRole.paper),
    BadgeRect(17.0, 19.0, 30.0, 9.0, 4.0, BadgeRole.main),
    BadgeRect(17.0, 23.0, 30.0, 5.0, 0.0, BadgeRole.main),
    BadgeRect(23.0, 15.0, 3.0, 8.0, 1.5, BadgeRole.deep),
    BadgeRect(38.0, 15.0, 3.0, 8.0, 1.5, BadgeRole.deep),
    BadgePath('M24 36.5 L29.5 42 L40.5 31 L43 33.5 L29.5 47 L21.5 39 Z', BadgeRole.main),
  ]),
  'word_collector': (family: 'yellow', shapes: [
    BadgeRect(15.0, 19.0, 24.0, 18.0, 3.0, BadgeRole.light),
    BadgeRect(20.0, 24.0, 24.0, 18.0, 3.0, BadgeRole.main),
    BadgeRect(25.0, 29.0, 24.0, 18.0, 3.0, BadgeRole.paper),
    BadgeRect(29.0, 34.0, 12.0, 3.0, 1.5, BadgeRole.deep),
    BadgeRect(29.0, 39.5, 16.0, 2.5, 1.25, BadgeRole.main),
  ]),
  'memory_keeper': (family: 'blue', shapes: [
    BadgeRect(18.0, 17.0, 28.0, 21.0, 4.0, BadgeRole.main),
    BadgeRect(23.0, 23.0, 14.0, 3.0, 1.5, BadgeRole.paper),
    BadgeRect(23.0, 29.0, 18.0, 3.0, 1.5, BadgeRole.light),
    BadgePath('M20 43 Q32 52 44 43 L41.5 41 L49 39.5 L47.5 47 L45.5 45.5 Q32 56 18.5 45.5 Z', BadgeRole.deep),
  ]),
  'goal_achiever': (family: 'coral', shapes: [
    BadgeCircle(30.0, 35.0, 15.0, BadgeRole.main),
    BadgeCircle(30.0, 35.0, 10.5, BadgeRole.paper),
    BadgeCircle(30.0, 35.0, 6.0, BadgeRole.main),
    BadgeCircle(30.0, 35.0, 2.5, BadgeRole.paper),
    BadgePath('M29.6 35.4 L44.6 20.4 L46.4 22.2 L31.4 37.2 Z', BadgeRole.deep),
    BadgePath('M43 20 L44.5 13 L47 16.5 L51 17.5 L46 21.5 Z', BadgeRole.light),
  ]),
  'course_explorer': (family: 'teal', shapes: [
    BadgePath('M15 23 L26 19 L26 45 L15 49 Z', BadgeRole.light),
    BadgePath('M26 19 L38 23 L38 49 L26 45 Z', BadgeRole.paper),
    BadgePath('M38 23 L49 19 L49 45 L38 49 Z', BadgeRole.light),
    BadgeCircle(20.0, 41.0, 1.6, BadgeRole.deep),
    BadgeCircle(25.0, 37.0, 1.6, BadgeRole.deep),
    BadgeCircle(30.0, 34.5, 1.6, BadgeRole.deep),
    BadgePath('M36 14 Q43 14 43 21 Q43 26 36 33 Q29 26 29 21 Q29 14 36 14 Z', BadgeRole.main),
    BadgeCircle(36.0, 21.0, 2.8, BadgeRole.paper),
  ]),
  'dedicated_learner': (family: 'yellow', shapes: [
    BadgePath('M24 38 L20 52 L25.5 49.5 L28.5 54 L31 40 Z', BadgeRole.deep),
    BadgePath('M40 38 L44 52 L38.5 49.5 L35.5 54 L33 40 Z', BadgeRole.deep),
    BadgePath('M32.0 14.5 L35.3 17.8 L39.8 16.6 L40.9 21.1 L45.4 22.3 L44.2 26.7 L47.5 30.0 L44.2 33.3 L45.4 37.8 L40.9 38.9 L39.8 43.4 L35.3 42.2 L32.0 45.5 L28.7 42.2 L24.3 43.4 L23.1 38.9 L18.6 37.8 L19.8 33.3 L16.5 30.0 L19.8 26.7 L18.6 22.3 L23.1 21.1 L24.2 16.6 L28.7 17.8 Z', BadgeRole.main),
    BadgeCircle(32.0, 30.0, 10.0, BadgeRole.light),
    BadgeCircle(32.0, 30.0, 6.5, BadgeRole.paper),
  ]),
};

const badgePalettes = <Brightness, Map<String, Map<BadgeRole, Color>>>{
  Brightness.light: {
    'orange': {BadgeRole.ring: Color(0xffffd3b0), BadgeRole.bg: Color(0xffffeadb), BadgeRole.main: Color(0xffff8029), BadgeRole.deep: Color(0xffa64609), BadgeRole.light: Color(0xffffb37a), BadgeRole.paper: Color(0xfffffaf3)},
    'yellow': {BadgeRole.ring: Color(0xffffe2a0), BadgeRole.bg: Color(0xfffff2d3), BadgeRole.main: Color(0xfff0b03a), BadgeRole.deep: Color(0xff8a5d0c), BadgeRole.light: Color(0xffffd77d), BadgeRole.paper: Color(0xfffffaf3)},
    'teal': {BadgeRole.ring: Color(0xffb9e2de), BadgeRole.bg: Color(0xffdff2f0), BadgeRole.main: Color(0xff2f9c94), BadgeRole.deep: Color(0xff1b625c), BadgeRole.light: Color(0xff86d2ca), BadgeRole.paper: Color(0xfffffaf3)},
    'green': {BadgeRole.ring: Color(0xffc6e2bf), BadgeRole.bg: Color(0xffe4f1e2), BadgeRole.main: Color(0xff5f9e4f), BadgeRole.deep: Color(0xff35602a), BadgeRole.light: Color(0xffa4ca91), BadgeRole.paper: Color(0xfffffaf3)},
    'blue': {BadgeRole.ring: Color(0xffc9daf2), BadgeRole.bg: Color(0xffe6eefa), BadgeRole.main: Color(0xff4f7fc0), BadgeRole.deep: Color(0xff2b4f83), BadgeRole.light: Color(0xff9dbbe6), BadgeRole.paper: Color(0xfffffaf3)},
    'coral': {BadgeRole.ring: Color(0xffffc8bc), BadgeRole.bg: Color(0xffffe6e0), BadgeRole.main: Color(0xffe5654e), BadgeRole.deep: Color(0xff9c3a2a), BadgeRole.light: Color(0xffffa391), BadgeRole.paper: Color(0xfffffaf3)},
    'locked': {BadgeRole.ring: Color(0xffe4d9cd), BadgeRole.bg: Color(0xfff5eee6), BadgeRole.main: Color(0xffb9aca0), BadgeRole.deep: Color(0xff8c7d71), BadgeRole.light: Color(0xffd8cdc2), BadgeRole.paper: Color(0xfffdf9f4)},
  },
  Brightness.dark: {
    'orange': {BadgeRole.ring: Color(0xff5a3a24), BadgeRole.bg: Color(0xff3a2a20), BadgeRole.main: Color(0xffff913e), BadgeRole.deep: Color(0xffffd2ae), BadgeRole.light: Color(0xffc4672a), BadgeRole.paper: Color(0xfffff6ec)},
    'yellow': {BadgeRole.ring: Color(0xff5a4723), BadgeRole.bg: Color(0xff3b3120), BadgeRole.main: Color(0xfff5bf52), BadgeRole.deep: Color(0xffffe6ad), BadgeRole.light: Color(0xffb98a2c), BadgeRole.paper: Color(0xfffff6ec)},
    'teal': {BadgeRole.ring: Color(0xff25524e), BadgeRole.bg: Color(0xff1f3735), BadgeRole.main: Color(0xff4fbdb3), BadgeRole.deep: Color(0xffc4efe9), BadgeRole.light: Color(0xff2b8179), BadgeRole.paper: Color(0xfffff6ec)},
    'green': {BadgeRole.ring: Color(0xff3a5230), BadgeRole.bg: Color(0xff263424), BadgeRole.main: Color(0xff8cc07a), BadgeRole.deep: Color(0xffe4f3d7), BadgeRole.light: Color(0xff5b8a4b), BadgeRole.paper: Color(0xfffff6ec)},
    'blue': {BadgeRole.ring: Color(0xff304a6e), BadgeRole.bg: Color(0xff222f40), BadgeRole.main: Color(0xff7aa5e0), BadgeRole.deep: Color(0xffd7e5f8), BadgeRole.light: Color(0xff456fa8), BadgeRole.paper: Color(0xfffff6ec)},
    'coral': {BadgeRole.ring: Color(0xff6a3a31), BadgeRole.bg: Color(0xff3d2623), BadgeRole.main: Color(0xfff2826e), BadgeRole.deep: Color(0xffffd6cd), BadgeRole.light: Color(0xffb4523f), BadgeRole.paper: Color(0xfffff6ec)},
    'locked': {BadgeRole.ring: Color(0xff444446), BadgeRole.bg: Color(0xff2e2f31), BadgeRole.main: Color(0xff8a8681), BadgeRole.deep: Color(0xffc2bdb7), BadgeRole.light: Color(0xff5f5d5a), BadgeRole.paper: Color(0xffa7a29c)},
  },
};
// dart format on
