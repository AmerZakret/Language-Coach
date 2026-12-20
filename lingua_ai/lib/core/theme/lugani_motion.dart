import 'package:flutter/material.dart';

abstract final class LuganiMotion {
  static const press = Duration(milliseconds: 110);
  static const hover = Duration(milliseconds: 170);
  static const component = Duration(milliseconds: 220);
  static const disclosure = Duration(milliseconds: 250);
  static const page = Duration(milliseconds: 260);
  static const celebration = Duration(milliseconds: 480);
  static const curve = Curves.easeOutCubic;

  static Duration duration(BuildContext context, Duration preference) =>
      MediaQuery.disableAnimationsOf(context) ? Duration.zero : preference;
}

/// A small route or state entrance that leaves layout, focus and scrolling to Flutter.
class LuganiEntrance extends StatelessWidget {
  const LuganiEntrance({
    super.key,
    required this.child,
    this.duration = LuganiMotion.component,
  });

  final Widget child;
  final Duration duration;

  @override
  Widget build(BuildContext context) {
    final effective = LuganiMotion.duration(context, duration);
    final canAnimate = effective != Duration.zero;
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: canAnimate ? 0 : 1, end: 1),
      duration: effective,
      curve: LuganiMotion.curve,
      child: child,
      builder: (context, value, stableChild) => Opacity(
        opacity: canAnimate ? .72 + value * .28 : 1,
        child: Transform.translate(
          offset: Offset(0, canAnimate ? (1 - value) * 5 : 0),
          child: stableChild,
        ),
      ),
    );
  }
}
