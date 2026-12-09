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
      semanticLabel: 'lugani',
      width: width,
      height: width * 140 / 486,
      fit: BoxFit.contain,
    );
  }
}
