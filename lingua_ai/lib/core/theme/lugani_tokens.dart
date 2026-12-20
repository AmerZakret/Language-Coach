import 'package:flutter/material.dart';

@immutable
class LuganiTokens extends ThemeExtension<LuganiTokens> {
  const LuganiTokens({
    required this.sidebar,
    required this.hero,
    required this.track,
    required this.sage,
    required this.leaf,
    required this.blue,
    required this.accent,
  });

  static const light = LuganiTokens(
    sidebar: Color(0xfffcf7f0),
    hero: Color(0xffffebdb),
    track: Color(0xffeadfd3),
    sage: Color(0xff647e4c),
    leaf: Color(0xff384b26),
    blue: Color(0xffe7f1fa),
    accent: Color(0xffa64609),
  );
  static const dark = LuganiTokens(
    sidebar: Color(0xff1e1f21),
    hero: Color(0xff2a2a2c),
    track: Color(0xff49494a),
    sage: Color(0xffa4ca91),
    leaf: Color(0xffe4f3d7),
    blue: Color(0xff242f3b),
    accent: Color(0xffffad6c),
  );

  static const space = 16.0;
  static const panelRadius = 20.0;
  static const compactWidth = 900.0;
  static const target = 48.0;
  static const collapsedRail = 79.0;
  static const icon = 22.0;

  final Color sidebar, hero, track, sage, leaf, blue, accent;

  static LuganiTokens of(BuildContext context) =>
      Theme.of(context).extension<LuganiTokens>() ??
      (Theme.of(context).brightness == Brightness.dark ? dark : light);

  @override
  LuganiTokens copyWith({
    Color? sidebar,
    Color? hero,
    Color? track,
    Color? sage,
    Color? leaf,
    Color? blue,
    Color? accent,
  }) => LuganiTokens(
    sidebar: sidebar ?? this.sidebar,
    hero: hero ?? this.hero,
    track: track ?? this.track,
    sage: sage ?? this.sage,
    leaf: leaf ?? this.leaf,
    blue: blue ?? this.blue,
    accent: accent ?? this.accent,
  );

  @override
  LuganiTokens lerp(LuganiTokens? other, double t) => other == null
      ? this
      : LuganiTokens(
          sidebar: Color.lerp(sidebar, other.sidebar, t)!,
          hero: Color.lerp(hero, other.hero, t)!,
          track: Color.lerp(track, other.track, t)!,
          sage: Color.lerp(sage, other.sage, t)!,
          leaf: Color.lerp(leaf, other.leaf, t)!,
          blue: Color.lerp(blue, other.blue, t)!,
          accent: Color.lerp(accent, other.accent, t)!,
        );
}
