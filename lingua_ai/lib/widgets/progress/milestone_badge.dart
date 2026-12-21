import 'package:flutter/material.dart';

import 'badge_art.dart';

/// Parses the absolute M/L/Q/Z subset used by [badgeArt].
Path parseBadgePath(String data) {
  final path = Path();
  final tokens = RegExp(r'[A-Za-z]|-?\d+(?:\.\d+)?').allMatches(data).map((m) => m[0]!).toList();
  var index = 0;
  double next() => double.parse(tokens[index++]);
  String? command;
  while (index < tokens.length) {
    final token = tokens[index];
    if (RegExp(r'^[A-Za-z]$').hasMatch(token)) {
      command = token;
      index++;
      if (command == 'Z') {
        path.close();
        continue;
      }
    }
    switch (command) {
      case 'M':
        path.moveTo(next(), next());
        command = 'L'; // Implicit lineto after the first pair.
      case 'L':
        path.lineTo(next(), next());
      case 'Q':
        path.quadraticBezierTo(next(), next(), next(), next());
      default:
        throw FormatException('Unsupported badge path', data);
    }
  }
  return path;
}

class MilestoneBadgePainter extends CustomPainter {
  MilestoneBadgePainter(this.art, this.palette);
  final BadgeArt art;
  final Map<BadgeRole, Color> palette;

  static final _paths = <String, Path>{};

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 64, size.height / 64);
    Paint fill(BadgeRole role) => Paint()
      ..color = palette[role]!
      ..isAntiAlias = true;
    canvas.drawCircle(const Offset(32, 32), 30, fill(BadgeRole.ring));
    canvas.drawCircle(const Offset(32, 32), 26.5, fill(BadgeRole.bg));
    for (final shape in art.shapes) {
      switch (shape) {
        case BadgeCircle(:final cx, :final cy, :final r):
          canvas.drawCircle(Offset(cx, cy), r, fill(shape.role));
        case BadgeRect(:final x, :final y, :final w, :final h, :final rx):
          canvas.drawRRect(
            RRect.fromRectAndRadius(Rect.fromLTWH(x, y, w, h), Radius.circular(rx)),
            fill(shape.role),
          );
        case BadgePath(:final d):
          canvas.drawPath(_paths.putIfAbsent(d, () => parseBadgePath(d)), fill(shape.role));
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(MilestoneBadgePainter oldDelegate) =>
      oldDelegate.art != art || oldDelegate.palette != palette;
}

class MilestoneBadge extends StatelessWidget {
  const MilestoneBadge({super.key, required this.art, required this.earned, this.size = 64});
  final String art;
  final bool earned;
  final double size;

  @override
  Widget build(BuildContext context) {
    final badge = badgeArt[art];
    if (badge == null) return SizedBox.square(dimension: size);
    final palettes = badgePalettes[Theme.of(context).brightness]!;
    return ExcludeSemantics(
      child: CustomPaint(
        size: Size.square(size),
        painter: MilestoneBadgePainter(badge, palettes[earned ? badge.family : 'locked']!),
      ),
    );
  }
}
