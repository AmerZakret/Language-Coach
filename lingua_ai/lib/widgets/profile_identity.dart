import 'package:flutter/material.dart';
import '../core/theme/lugani_tokens.dart';
import 'lugani_learning.dart';

final _letter = RegExp(r'\p{L}', unicode: true);

String profileInitials(String? name) {
  final safe = name?.trim() ?? '';
  if (safe.isEmpty || safe.contains('@')) return '';
  final initials = <String>[];
  for (final word in safe.split(RegExp(r'\s+'))) {
    for (final cluster in word.characters) {
      if (!_letter.hasMatch(cluster)) continue;
      final upper = cluster.toUpperCase();
      initials.add(upper.characters.length == 1 ? upper : cluster);
      break;
    }
  }
  if (initials.isEmpty) return '';
  return initials.length == 1 ? initials.first : initials.first + initials.last;
}

class ProfileIdentity extends StatelessWidget {
  const ProfileIdentity({super.key, this.name, this.size = 72});
  final String? name;
  final double size;

  @override
  Widget build(BuildContext context) {
    final initials = profileInitials(name);
    final colors = LuganiTokens.of(context);
    return ExcludeSemantics(
      child: Container(
        height: size,
        width: size,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          color: colors.hero,
          border: Border.all(
            color: Theme.of(context).colorScheme.surface,
            width: 2,
          ),
        ),
        alignment: Alignment.center,
        child: initials.isEmpty
            ? LuganiIcon('user', size: size * .43, color: colors.accent)
            : FittedBox(
                fit: BoxFit.scaleDown,
                child: Padding(
                  padding: EdgeInsets.all(size * .12),
                  child: Text(
                    initials,
                    style: TextStyle(
                      color: colors.accent,
                      fontWeight: FontWeight.w900,
                      fontSize: size * .33,
                    ),
                  ),
                ),
              ),
      ),
    );
  }
}
