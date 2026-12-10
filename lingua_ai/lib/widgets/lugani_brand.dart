import 'package:flutter/material.dart';

class LuganiBrand extends StatelessWidget {
  const LuganiBrand({super.key, this.width = 128});

  final double width;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return Image.asset(
      dark
          ? 'assets/images/lugani-wordmark-dark.png'
          : 'assets/images/lugani-wordmark.png',
      semanticLabel: 'Lugani',
      width: width,
      height: width * 140 / 510,
      fit: BoxFit.contain,
    );
  }
}

class LuganiAuthBrand extends StatefulWidget {
  const LuganiAuthBrand({super.key});

  @override
  State<LuganiAuthBrand> createState() => _LuganiAuthBrandState();
}

class _LuganiAuthBrandState extends State<LuganiAuthBrand>
    with SingleTickerProviderStateMixin {
  late final _motion = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 640),
  );
  bool _started = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _motion.value = 1;
    } else if (!_started) {
      _motion.forward();
    }
    _started = true;
  }

  @override
  void dispose() {
    _motion.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final suffix = Theme.of(context).brightness == Brightness.dark
        ? '-dark'
        : '';
    const width = 163.0;
    const height = width * 140 / 510;
    const emblemWidth = width * 129 / 510;
    return Semantics(
      image: true,
      label: 'Lugani',
      child: ExcludeSemantics(
        child: SizedBox(
          width: width,
          height: height,
          child: Stack(
            alignment: Alignment.centerLeft,
            clipBehavior: Clip.none,
            children: [
              Image.asset(
                'assets/images/lugani-wordmark-letters$suffix.png',
                width: width,
                height: height,
              ),
              SlideTransition(
                position: Tween(begin: const Offset(0, -.20), end: Offset.zero)
                    .animate(
                      CurvedAnimation(
                        parent: _motion,
                        curve: Curves.easeOutCubic,
                      ),
                    ),
                child: Image.asset(
                  'assets/images/lugani-quote-upper$suffix.png',
                  width: emblemWidth,
                  height: height,
                ),
              ),
              SlideTransition(
                position: Tween(begin: const Offset(0, .20), end: Offset.zero)
                    .animate(
                      CurvedAnimation(
                        parent: _motion,
                        curve: Curves.easeOutQuart,
                      ),
                    ),
                child: Image.asset(
                  'assets/images/lugani-quote-lower.png',
                  width: emblemWidth,
                  height: height,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
