import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import 'welcome_copy.dart';

part 'welcome_art_data.dart';

/// Automatic scene change interval, matching the web welcome (6 s).
const sceneInterval = Duration(seconds: 6);

enum ArtMotion { none, drift, driftAlt, wave, steam, flag }

class ArtTransform {
  const ArtTransform._(this.kind, this.values);
  ArtTransform.rotate(double degrees, [double cx = 0, double cy = 0]) : this._('rotate', [degrees, cx, cy]);
  ArtTransform.translate(double x, [double y = 0]) : this._('translate', [x, y]);
  ArtTransform.scale(double x, [double? y]) : this._('scale', [x, y ?? x]);
  final String kind;
  final List<double> values;

  void apply(Canvas canvas) {
    switch (kind) {
      case 'rotate':
        canvas.translate(values[1], values[2]);
        canvas.rotate(values[0] * math.pi / 180);
        canvas.translate(-values[1], -values[2]);
      case 'translate':
        canvas.translate(values[0], values[1]);
      default:
        canvas.scale(values[0], values[1]);
    }
  }
}

class ArtGeometry {
  ArtGeometry.rect(double x, double y, double w, double h, double r)
      : path = Path()..addRRect(RRect.fromRectAndRadius(Rect.fromLTWH(x, y, w, h), Radius.circular(r))),
        text = null,
        origin = Offset.zero;
  ArtGeometry.ellipse(double cx, double cy, double rx, double ry)
      : path = Path()..addOval(Rect.fromCenter(center: Offset(cx, cy), width: rx * 2, height: ry * 2)),
        text = null,
        origin = Offset.zero;
  ArtGeometry.path(String data)
      : path = parseSvgPath(data),
        text = null,
        origin = Offset.zero;
  ArtGeometry.text(double x, double y, this.text)
      : path = null,
        origin = Offset(x, y);
  final Path? path;
  final String? text;
  final Offset origin;
}

class ArtShape {
  const ArtShape(this.geometry, this.style, this.transforms, this.motion, this.delayMs);
  final ArtGeometry geometry;
  final String style;
  final List<ArtTransform> transforms;
  final ArtMotion motion;
  final int delayMs;
}

/// Parses the absolute SVG path commands the Lugani scenes use (M L H V C Z).
Path parseSvgPath(String data) {
  final path = Path();
  final tokens = RegExp(r'[MLHVCZ]|-?\d*\.?\d+(?:e-?\d+)?', caseSensitive: false)
      .allMatches(data)
      .map((match) => match[0]!)
      .toList();
  var i = 0;
  var command = 'M';
  var current = Offset.zero;
  double next() => double.parse(tokens[i++]);
  while (i < tokens.length) {
    if (RegExp(r'^[A-Za-z]$').hasMatch(tokens[i])) command = tokens[i++].toUpperCase();
    switch (command) {
      case 'M':
        current = Offset(next(), next());
        path.moveTo(current.dx, current.dy);
        command = 'L';
      case 'L':
        current = Offset(next(), next());
        path.lineTo(current.dx, current.dy);
      case 'H':
        current = Offset(next(), current.dy);
        path.lineTo(current.dx, current.dy);
      case 'V':
        current = Offset(current.dx, next());
        path.lineTo(current.dx, current.dy);
      case 'C':
        final values = [next(), next(), next(), next(), next(), next()];
        current = Offset(values[4], values[5]);
        path.cubicTo(values[0], values[1], values[2], values[3], values[4], values[5]);
      case 'Z':
        path.close();
      default:
        throw FormatException('Unsupported path command $command');
    }
  }
  return path;
}

/// Theme-specific art palette; dark artwork is tuned, not inverted.
class ArtPalette {
  const ArtPalette._(this.colors);
  final Map<String, Color> colors;
  Color operator [](String name) => colors[name]!;

  static const dark = ArtPalette._({
    'stage': Color(0xFF222326), 'shadow': Color(0xFF111214), 'paper': Color(0xFFF4ECE2),
    'paper-shade': Color(0xFFDDD0C2), 'line': Color(0xFFB9AA9A), 'ink': Color(0xFF5B5047),
    'ink-on-paper': Color(0xFF4A3B30), 'orange': Color(0xFFFF8A3D), 'orange-soft': Color(0xFFFFC49A),
    'apricot': Color(0xFFFFCFA8), 'coffee': Color(0xFF6E4630), 'cream': Color(0xFFFFF1E2),
    'wood': Color(0xFF8D6648), 'steam': Color(0xFF8A8784), 'sage': Color(0xFF8FBF9F),
    'sage-deep': Color(0xFF5F9A76), 'sage-soft': Color(0xFFCFE5D6), 'blue': Color(0xFF6FB4C8),
    'blue-soft': Color(0xFF2C4B57), 'blue-line': Color(0xFF8CCBDC), 'lavender': Color(0xFFB9A6EF),
    'lavender-deep': Color(0xFF9883D8), 'amber': Color(0xFFFFC861), 'word-sage': Color(0xFF2F5D41),
    'word-orange': Color(0xFF8A3A0C),
  });
  static const light = ArtPalette._({
    'stage': Color(0xFFFBEFE3), 'shadow': Color(0xFFEFDCCB), 'paper': Color(0xFFFFFFFF),
    'paper-shade': Color(0xFFF3E8DC), 'line': Color(0xFFD9C8B6), 'ink': Color(0xFF4B3427),
    'ink-on-paper': Color(0xFF4B3427), 'orange': Color(0xFFFF8029), 'orange-soft': Color(0xFFFFD0AD),
    'apricot': Color(0xFFFFD8B8), 'coffee': Color(0xFF7A4A2D), 'cream': Color(0xFFFFF4E6),
    'wood': Color(0xFFC98F62), 'steam': Color(0xFFD6C3B2), 'sage': Color(0xFF8CBB98),
    'sage-deep': Color(0xFF5D9670), 'sage-soft': Color(0xFFDCEFE1), 'blue': Color(0xFF4F9DB4),
    'blue-soft': Color(0xFFDCF0F5), 'blue-line': Color(0xFF4F9DB4), 'lavender': Color(0xFFB7A3EC),
    'lavender-deep': Color(0xFF957FD6), 'amber': Color(0xFFFFC45A), 'word-sage': Color(0xFF2F5D41),
    'word-orange': Color(0xFF8A3A0C),
  });

  static ArtPalette of(BuildContext context) =>
      Theme.of(context).brightness == Brightness.dark ? dark : light;
}

class _Stroke {
  const _Stroke(this.color, this.width, {this.opacity = 1, this.dash});
  final String color;
  final double width;
  final double opacity;
  final List<double>? dash;
}

const _strokes = {
  'w-orange-line': _Stroke('orange', 12),
  'w-ink-line': _Stroke('ink', 10),
  'w-blue-line': _Stroke('blue', 9),
  'w-blue-line-thin': _Stroke('blue-line', 3, opacity: .55),
  'w-steam-line': _Stroke('steam', 7),
  'w-line-stroke': _Stroke('line', 5),
  'w-lavender-line': _Stroke('lavender-deep', 5),
  'w-route': _Stroke('orange', 4, dash: [2, 11]),
  'w-route|w-route-small': _Stroke('orange', 3, dash: [2, 8]),
};

String _fillColor(String style) => switch (style) {
      'w-line-fill' => 'line',
      'w-spark' => 'orange',
      'w-spark|w-spark-blue' => 'blue',
      'w-word' => 'ink-on-paper',
      'w-word|w-word-sage' => 'word-sage',
      'w-word|w-word-orange' => 'word-orange',
      _ => style.substring(2),
    };

Path _dashed(Path source, List<double> pattern) {
  final result = Path();
  for (final metric in source.computeMetrics()) {
    var distance = 0.0;
    var draw = true;
    var index = 0;
    while (distance < metric.length) {
      final length = pattern[index % pattern.length];
      if (draw) result.addPath(metric.extractPath(distance, distance + length), Offset.zero);
      distance += length;
      draw = !draw;
      index++;
    }
  }
  return result;
}

class ScenePainter extends CustomPainter {
  ScenePainter(this.shapes, this.palette, this.phase, {this.fontFamily = AppTheme.serif})
      : super(repaint: phase);
  final List<ArtShape> shapes;
  final ArtPalette palette;
  final Animation<double> phase;
  final String fontFamily;

  double _wave(double t, double period, int delayMs) {
    final value = ((t * 1000 - delayMs) / (period * 1000)) % 2;
    final linear = value < 1 ? value : 2 - value;
    return (1 - math.cos(linear * math.pi)) / 2;
  }

  @override
  void paint(Canvas canvas, Size size) {
    final scale = math.min(size.width / 400, size.height / 300);
    canvas.save();
    canvas.translate((size.width - 400 * scale) / 2, (size.height - 300 * scale) / 2);
    canvas.scale(scale);
    final seconds = phase.value * 60;
    final moving = phase.status == AnimationStatus.forward || phase.value > 0;
    for (final shape in shapes) {
      canvas.save();
      for (final transform in shape.transforms) {
        transform.apply(canvas);
      }
      var opacity = 1.0;
      if (moving) {
        switch (shape.motion) {
          case ArtMotion.drift:
            canvas.translate(0, -3 + 7 * _wave(seconds, 5.6, 0));
          case ArtMotion.driftAlt:
            canvas.translate(0, 4 - 7 * _wave(seconds, 4.8, 0));
          case ArtMotion.steam:
            final v = _wave(seconds, 3.2, 0);
            canvas.translate(0, 2 - 6 * v);
            opacity = .55 + .45 * v;
          case ArtMotion.wave:
            final bounds = shape.geometry.path!.getBounds();
            final factor = .72 + .34 * _wave(seconds, 1.6, shape.delayMs);
            canvas.translate(0, bounds.center.dy);
            canvas.scale(1, factor);
            canvas.translate(0, -bounds.center.dy);
          case ArtMotion.flag || ArtMotion.none:
            break;
        }
      }
      final text = shape.geometry.text;
      if (text != null) {
        final painter = TextPainter(
          text: TextSpan(
            text: text,
            style: TextStyle(
              fontFamily: fontFamily,
              fontWeight: FontWeight.w800,
              fontSize: 25,
              color: palette[_fillColor(shape.style)],
            ),
          ),
          textDirection: TextDirection.ltr,
        )..layout();
        // SVG text is positioned by its baseline.
        final baseline = painter.computeDistanceToActualBaseline(TextBaseline.alphabetic);
        painter.paint(canvas, shape.geometry.origin - Offset(0, baseline));
      } else {
        final stroke = _strokes[shape.style];
        final paint = Paint()..isAntiAlias = true;
        var path = shape.geometry.path!;
        if (stroke != null) {
          paint
            ..style = PaintingStyle.stroke
            ..strokeWidth = stroke.width
            ..strokeCap = StrokeCap.round
            ..strokeJoin = StrokeJoin.round
            ..color = palette[stroke.color].withValues(alpha: stroke.opacity * opacity);
          if (stroke.dash != null) path = _dashed(path, stroke.dash!);
        } else {
          paint.color = palette[_fillColor(shape.style)].withValues(alpha: opacity);
        }
        canvas.drawPath(path, paint);
      }
      canvas.restore();
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(ScenePainter old) => old.shapes != shapes || old.palette != palette;
}

int get welcomeSceneCount => _sceneIds.length;
@visibleForTesting
List<ArtShape> sceneShapes(String id) => _scenes[id]!;

/// One still or gently moving scene on the tinted Lugani stage.
class _SceneCanvas extends StatelessWidget {
  const _SceneCanvas({super.key, required this.id, required this.phase, required this.label});
  final String id;
  final Animation<double> phase;
  final String? label;

  @override
  Widget build(BuildContext context) {
    final palette = ArtPalette.of(context);
    final canvas = CustomPaint(
      painter: ScenePainter(_scenes[id]!, palette, phase),
      child: const SizedBox.expand(),
    );
    return label == null
        ? ExcludeSemantics(child: canvas)
        : Semantics(image: true, label: label, child: ExcludeSemantics(child: canvas));
  }
}

/// The finished-setup illustration (hill, flag and route).
class ReadyArt extends StatelessWidget {
  const ReadyArt({super.key, this.height = 180});
  final double height;

  @override
  Widget build(BuildContext context) => SizedBox(
        height: height,
        child: const _SceneCanvas(id: 'ready', phase: kAlwaysDismissedAnimation, label: null),
      );
}

/// Rotating welcome illustrations. Rotation runs only while motion is allowed,
/// the art is not paused and the app is in the foreground; buttons and text
/// around it never move when a scene changes.
class WelcomeArt extends StatefulWidget {
  const WelcomeArt({super.key, this.interval = sceneInterval});
  final Duration interval;

  @override
  State<WelcomeArt> createState() => WelcomeArtState();
}

@visibleForTesting
class WelcomeArtState extends State<WelcomeArt>
    with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  late final AnimationController _phase = AnimationController(
    vsync: this,
    duration: const Duration(seconds: 60),
  );
  Timer? _timer;
  int index = 0;
  bool paused = false;
  bool _foreground = true;
  bool _reduced = false;

  bool get rotating => !_reduced && !paused && _foreground;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _reduced = MediaQuery.disableAnimationsOf(context);
    _sync();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _sync();
  }

  void _sync() {
    _timer?.cancel();
    _timer = null;
    if (rotating) {
      _timer = Timer(widget.interval, () {
        if (!mounted) return;
        setState(() => index = (index + 1) % _sceneIds.length);
        _sync();
      });
      if (!_phase.isAnimating) _phase.repeat();
    } else {
      _phase.stop();
      if (_reduced || paused) _phase.value = 0;
    }
  }

  void show(int value) {
    setState(() => index = value);
    _sync();
  }

  void togglePause() {
    setState(() => paused = !paused);
    _sync();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    _phase.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final palette = ArtPalette.of(context);
    final id = _sceneIds[index];
    final label = welcomeCopy(_sceneLabels[index]);
    return Semantics(
      container: true,
      label: welcomeCopy('artLabel'),
      child: Material(
        color: palette['stage'],
        borderRadius: BorderRadius.circular(28),
        clipBehavior: Clip.antiAlias,
        // Controls overlay the stage's lower edge so small stages keep their art.
        child: Stack(
          children: [
            Positioned.fill(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(12, 10, 12, 30),
                child: AnimatedSwitcher(
                  duration: LuganiMotion.duration(context, const Duration(milliseconds: 600)),
                  switchInCurve: Curves.easeOutCubic,
                  switchOutCurve: Curves.easeInCubic,
                  transitionBuilder: (child, animation) => FadeTransition(
                    opacity: animation,
                    child: SlideTransition(
                      position: Tween(begin: const Offset(.025, 0), end: Offset.zero).animate(animation),
                      child: child,
                    ),
                  ),
                  child: _SceneCanvas(key: ValueKey(id), id: id, phase: _phase, label: label),
                ),
              ),
            ),
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 0),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  for (var i = 0; i < _sceneIds.length; i++)
                    Semantics(
                      button: true,
                      selected: i == index,
                      label: welcomeCopy('showScene', {'n': i + 1, 'total': _sceneIds.length}),
                      excludeSemantics: true,
                      child: InkResponse(
                        onTap: () => show(i),
                        radius: 20,
                        child: SizedBox(
                          width: 32,
                          height: 44,
                          child: Center(
                            child: AnimatedContainer(
                              duration: LuganiMotion.duration(context, LuganiMotion.component),
                              curve: LuganiMotion.curve,
                              width: i == index ? 22 : 8,
                              height: 8,
                              decoration: BoxDecoration(
                                color: i == index ? AppTheme.action : scheme.outline.withValues(alpha: .55),
                                borderRadius: BorderRadius.circular(8),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  if (!_reduced)
                    IconButton(
                      tooltip: welcomeCopy(paused ? 'playArt' : 'pauseArt'),
                      isSelected: paused,
                      onPressed: togglePause,
                      icon: Icon(paused ? Icons.play_arrow_rounded : Icons.pause_rounded, size: 20),
                    ),
                ],
              ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
