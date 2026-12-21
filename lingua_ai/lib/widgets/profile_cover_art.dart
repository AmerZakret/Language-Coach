import 'package:flutter/material.dart';
import '../core/theme/app_theme.dart';
import '../core/theme/lugani_tokens.dart';

class ProfileCoverArt extends CustomPainter {
  ProfileCoverArt(this.tokens, this.scheme);

  final LuganiTokens tokens;
  final ColorScheme scheme;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 252, size.height / 120);
    final ink = Paint()..color = tokens.blue;
    final book = Path()
      ..moveTo(29, 58)
      ..quadraticBezierTo(61, 38, 95, 58)
      ..quadraticBezierTo(128, 38, 161, 58)
      ..lineTo(161, 106)
      ..quadraticBezierTo(128, 88, 95, 104)
      ..quadraticBezierTo(61, 88, 29, 106)
      ..close();
    canvas.drawPath(book, ink);
    final stroke = Paint()
      ..color = scheme.onSurface
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.round
      ..style = PaintingStyle.stroke;
    canvas.drawPath(book, stroke);
    final pages = Path()
      ..moveTo(95, 58)
      ..lineTo(95, 104)
      ..moveTo(41, 70)
      ..quadraticBezierTo(60, 62, 81, 70)
      ..moveTo(41, 82)
      ..quadraticBezierTo(60, 74, 81, 82)
      ..moveTo(109, 70)
      ..quadraticBezierTo(128, 62, 148, 70)
      ..moveTo(109, 82)
      ..quadraticBezierTo(128, 74, 148, 82);
    canvas.drawPath(pages, stroke);

    ink.color = AppTheme.actionFill;
    canvas.drawRRect(
      RRect.fromRectAndRadius(
        const Rect.fromLTRB(133, 16, 203, 57),
        const Radius.circular(9),
      ),
      ink,
    );
    canvas.drawPath(
      Path()
        ..moveTo(163, 53)
        ..lineTo(176, 57)
        ..lineTo(163, 69)
        ..close(),
      ink,
    );
    stroke.color = AppTheme.onActionFill;
    canvas.drawLine(const Offset(149, 32), const Offset(186, 32), stroke);
    canvas.drawLine(const Offset(149, 43), const Offset(174, 43), stroke);

    ink.color = tokens.sage;
    canvas.drawCircle(const Offset(110, 27), 4, ink);
    stroke.color = tokens.sage;
    canvas.drawLine(const Offset(181, 88), const Offset(181, 102), stroke);
    canvas.drawLine(const Offset(174, 95), const Offset(188, 95), stroke);
    ink.color = tokens.accent;
    canvas.drawCircle(const Offset(52, 26), 3, ink);
    ink.color = tokens.leaf;
    canvas.drawPath(
      Path()
        ..moveTo(209, 74)
        ..lineTo(244, 63)
        ..lineTo(225, 99)
        ..lineTo(222, 83)
        ..close(),
      ink,
    );
    canvas.restore();
  }

  @override
  bool shouldRepaint(ProfileCoverArt oldDelegate) =>
      oldDelegate.tokens != tokens || oldDelegate.scheme != scheme;
}
