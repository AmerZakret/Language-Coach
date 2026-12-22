import 'dart:async' show TimeoutException;

import 'package:flutter/material.dart';
import 'package:http/http.dart' show ClientException;

import '../../core/localization/language_service.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../services/auth_api_service.dart';
import '../../services/auth_service.dart';
import '../../services/theme_service.dart';
import '../../widgets/lugani_brand.dart';
import 'welcome_copy.dart';

enum AuthMode { login, register }

/// Mirrors the backend DTOs: name 1–100, email shape ≤254, password 6–128 for
/// registration. Login only requires values, so it adds no account hints.
Map<String, String> validateAuthInput(
  AuthMode mode, {
  String name = '',
  required String email,
  required String password,
}) {
  final errors = <String, String>{};
  final register = mode == AuthMode.register;
  if (register) {
    if (name.trim().isEmpty) {
      errors['name'] = 'nameRequired';
    } else if (name.trim().length > 100) {
      errors['name'] = 'nameTooLong';
    }
  }
  final address = email.trim();
  if (address.isEmpty || address.length > 254 || !RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(address)) {
    errors['email'] = 'emailInvalid';
  }
  if (password.isEmpty) {
    errors['password'] = 'passwordRequired';
  } else if (password.length > 128) {
    errors['password'] = 'passwordLong';
  } else if (register && password.length < 6) {
    errors['password'] = 'passwordShort';
  }
  return errors;
}

/// Maps failures to fixed copy keys. Raw server or exception text is never shown.
String authErrorKey(AuthMode mode, Object error) {
  if (error is ClientException || error is TimeoutException) return 'network';
  if (error is AuthRequestException) {
    final status = error.statusCode;
    if (status == 429) return 'rateLimited';
    if (status == 401) return mode == AuthMode.login ? 'invalidCredentials' : 'server';
    if (mode == AuthMode.register && status == 409) return 'emailTaken';
    if (status == 400) {
      if (mode == AuthMode.login) return 'invalidCredentials';
      return error.message.toLowerCase().contains('reserved') ? 'emailReserved' : 'fixFields';
    }
    return 'server';
  }
  final text = error.toString().toLowerCase();
  if (text.contains('socket') || text.contains('connection') || text.contains('offline')) return 'network';
  return 'server';
}

/// Starts at most one guest session at a time. An existing guest or account is
/// reused, so repeated Get Started or Continue as Guest taps never create
/// duplicate guests. Returns false only when the session changed underneath.
abstract final class GuestEntry {
  static Future<bool>? _inFlight;

  static Future<bool> start({AuthApiService? api}) {
    final auth = AuthService();
    if (auth.isLoggedIn || auth.isGuest) return Future.value(true);
    return _inFlight ??= _start(api ?? AuthApiService()).whenComplete(() => _inFlight = null);
  }

  static Future<bool> _start(AuthApiService api) async {
    final auth = AuthService();
    var session = auth.captureSession();
    try {
      final response = await api.loginGuest();
      if (!session.isDataCurrent) return false;
      final user = response['user'] as Map<String, dynamic>;
      final save = auth.setGuestSession(
        token: response['access_token'] as String,
        id: user['id'] as String,
        email: user['email'] as String,
        name: user['name'] as String,
      );
      session = auth.captureSession();
      await save;
    } catch (_) {
      if (!session.isDataCurrent) return false;
      // Existing behaviour: without the server, learn as a device-only guest.
      final save = auth.loginAsGuest();
      session = auth.captureSession();
      await save;
    }
    return session.isDataCurrent;
  }
}

/// Compact pre-sign-in controls: interface language and appearance.
class EntryPreferences extends StatelessWidget {
  const EntryPreferences({super.key, this.compact = false});
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final language = LanguageService();
    final theme = ThemeService();
    final mode = theme.mode;
    Widget segment<T>(List<(T, String, Widget)> items, T selected, ValueChanged<T> onSelected, String label) =>
        Semantics(
          container: true,
          label: label,
          child: SegmentedButton<T>(
            showSelectedIcon: false,
            style: const ButtonStyle(
              visualDensity: VisualDensity.compact,
              tapTargetSize: MaterialTapTargetSize.padded,
            ),
            segments: [
              for (final (value, tooltip, child) in items)
                ButtonSegment<T>(value: value, tooltip: tooltip, label: child),
            ],
            selected: {selected},
            onSelectionChanged: (values) => onSelected(values.first),
          ),
        );
    return Wrap(
      spacing: 8,
      runSpacing: 6,
      alignment: WrapAlignment.end,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        segment<String>(
          [('en', 'English', const Text('EN')), ('tr', 'Türkçe', const Text('TR'))],
          language.currentLanguage == 'tr' ? 'tr' : 'en',
          language.changeLanguage,
          welcomeCopy('interfaceLanguage'),
        ),
        segment<ThemeMode>(
          [
            (ThemeMode.light, welcomeCopy('themeLight'), const Icon(Icons.light_mode_outlined, size: 18)),
            (ThemeMode.dark, welcomeCopy('themeDark'), const Icon(Icons.dark_mode_outlined, size: 18)),
            if (!compact)
              (ThemeMode.system, welcomeCopy('themeSystem'), const Icon(Icons.brightness_auto_outlined, size: 18)),
          ],
          compact && mode == ThemeMode.system ? (theme.isDarkMode ? ThemeMode.dark : ThemeMode.light) : mode,
          theme.setMode,
          welcomeCopy('appearance'),
        ),
      ],
    );
  }
}

/// Brand plus preferences, shared by the welcome, onboarding and auth screens.
class EntryHeader extends StatelessWidget {
  const EntryHeader({super.key, this.leading});
  final Widget? leading;

  @override
  Widget build(BuildContext context) {
    final narrow = MediaQuery.sizeOf(context).width < 400;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 12, 4),
      child: Row(
        children: [
          ?leading,
          Expanded(
            child: Align(
              alignment: AlignmentDirectional.centerStart,
              child: LuganiBrand(width: narrow ? 92 : 124),
            ),
          ),
          EntryPreferences(compact: narrow),
        ],
      ),
    );
  }
}

/// A friendly inline message announced to assistive technology.
class EntryMessage extends StatelessWidget {
  const EntryMessage(this.text, {super.key, this.error = true});
  final String text;
  final bool error;

  @override
  Widget build(BuildContext context) => Semantics(
        liveRegion: true,
        child: Container(
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          decoration: BoxDecoration(
            color: error ? AppTheme.errorSurface : AppTheme.warningSurface,
            borderRadius: BorderRadius.circular(12),
          ),
          child: Text(text, style: TextStyle(color: error ? AppTheme.error : AppTheme.warning, height: 1.35)),
        ),
      );
}

/// Animates height changes, or changes instantly when motion is reduced
/// (a zero-duration AnimatedSize re-dirties itself during layout).
class LuganiSizeChange extends StatelessWidget {
  const LuganiSizeChange({super.key, required this.child, this.duration = LuganiMotion.component});
  final Widget child;
  final Duration duration;

  @override
  Widget build(BuildContext context) {
    final effective = LuganiMotion.duration(context, duration);
    if (effective == Duration.zero) return child;
    return AnimatedSize(duration: effective, curve: LuganiMotion.curve, alignment: Alignment.topCenter, child: child);
  }
}
