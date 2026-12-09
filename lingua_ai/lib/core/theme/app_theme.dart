import 'package:flutter/material.dart';
import 'package:lingua_ai/services/theme_service.dart';

class AppTheme {
  static const cream = Color(0xFFFFFBE6);
  static const ink = Color(0xFF23312C);
  static const forest = Color(0xFF16241E);
  static const ivory = Color(0xFFF5F2E6);
  static const mint = Color(0xFFB9E4C9);
  static const orange = Color(0xFFFF9800);
  static const primaryColor = Color(0xFF356859);
  static const secondaryColor = primaryColor;
  static const accentColor = primaryColor;
  static const errorColor = Color(0xFF8F3029);
  static const sans = 'Source Sans 3';
  static const serif = 'Source Serif 4';
  static const scriptFallbacks = ['Noto Sans Arabic'];

  static bool get _dark => ThemeService().isDarkMode;
  static Color get surfaceColor =>
      _dark ? const Color(0xFF20342C) : Colors.white;
  static Color get backgroundColor => _dark ? forest : const Color(0xFFF7F7F0);
  static Color get primaryLight =>
      _dark ? const Color(0xFF395646) : const Color(0xFFE2EFE5);
  static Color get textPrimary => _dark ? ivory : ink;
  static Color get textSecondary =>
      _dark ? const Color(0xFFBECAC0) : const Color(0xFF4E6258);
  static Color get border =>
      _dark ? const Color(0xFF50695B) : const Color(0xFF86988E);
  static Color get divider =>
      _dark ? const Color(0xFF334A3D) : const Color(0xFFCBD5C8);
  static Color get action => _dark ? mint : primaryColor;
  static Color get success => _dark ? mint : const Color(0xFF285740);
  static Color get successSurface =>
      _dark ? const Color(0xFF29483A) : const Color(0xFFE5F2E7);
  static Color get warning =>
      _dark ? const Color(0xFFFFD08A) : const Color(0xFF704500);
  static Color get warningSurface =>
      _dark ? const Color(0xFF453419) : const Color(0xFFFFF1D4);
  static Color get error => _dark ? const Color(0xFFFFBEB4) : errorColor;
  static Color get errorSurface =>
      _dark ? const Color(0xFF502E2A) : const Color(0xFFFAEAE6);
  static Color get textPrimaryColor => textPrimary;
  static Color get textSecondaryColor => textSecondary;
  static const cardRadius = 14.0;
  static const buttonRadius = 11.0;
  static const standardPadding = 24.0;

  static const premiumGradient = LinearGradient(
    colors: [primaryColor, primaryColor],
  );
  static const primaryGradient = premiumGradient;
  static LinearGradient get backgroundGradient =>
      LinearGradient(colors: [backgroundColor, backgroundColor]);
  static const List<BoxShadow> glassShadow = [];
  static const softShadow = glassShadow;
  static const cardShadow = glassShadow;

  static TextStyle editorial(double size) => TextStyle(
    fontFamily: serif,
    fontFamilyFallback: scriptFallbacks,
    fontWeight: FontWeight.w600,
    fontSize: size,
    height: 1.13,
    color: textPrimary,
  );

  static ThemeData get lightTheme => _theme(false);
  static ThemeData get darkTheme => _theme(true);

  static ThemeData _theme(bool dark) {
    final surface = dark ? const Color(0xFF20342C) : Colors.white;
    final text = dark ? ivory : ink;
    final primary = dark ? mint : primaryColor;
    final onPrimary = dark ? forest : Colors.white;
    final outline = dark ? const Color(0xFF50695B) : const Color(0xFF86988E);
    final selection = dark ? const Color(0xFF395646) : const Color(0xFFE2EFE5);
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(buttonRadius),
    );
    final scheme =
        ColorScheme.fromSeed(
          seedColor: primaryColor,
          brightness: dark ? Brightness.dark : Brightness.light,
        ).copyWith(
          primary: primary,
          onPrimary: onPrimary,
          secondary: primary,
          surface: surface,
          onSurface: text,
          outline: outline,
          primaryContainer: selection,
          onPrimaryContainer: text,
          secondaryContainer: selection,
          onSecondaryContainer: text,
          error: dark ? const Color(0xFFFFBEB4) : errorColor,
        );
    final base = ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      fontFamily: sans,
      fontFamilyFallback: scriptFallbacks,
      scaffoldBackgroundColor: dark ? forest : const Color(0xFFF7F7F0),
    );
    TextStyle title(TextStyle? style) => (style ?? const TextStyle()).copyWith(
      fontFamily: serif,
      fontWeight: FontWeight.w600,
      color: text,
    );
    return base.copyWith(
      textTheme: base.textTheme.copyWith(
        displayLarge: title(base.textTheme.displayLarge),
        headlineMedium: title(base.textTheme.headlineMedium),
        headlineSmall: title(base.textTheme.headlineSmall),
        titleLarge: title(base.textTheme.titleLarge),
      ),
      appBarTheme: AppBarTheme(
        backgroundColor: surface,
        foregroundColor: text,
        centerTitle: false,
        elevation: 0,
        scrolledUnderElevation: 0,
      ),
      dividerColor: dark ? const Color(0xFF334A3D) : const Color(0xFFCBD5C8),
      focusColor: primary.withValues(alpha: .26),
      textSelectionTheme: TextSelectionThemeData(
        cursorColor: primary,
        selectionColor: selection,
        selectionHandleColor: primary,
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: surface,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(buttonRadius),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(buttonRadius),
          borderSide: BorderSide(color: outline),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(buttonRadius),
          borderSide: BorderSide(color: primary, width: 2),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          minimumSize: const Size(48, 48),
          shape: shape,
          textStyle: const TextStyle(
            fontFamily: sans,
            fontSize: 16,
            fontWeight: FontWeight.w700,
          ),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: primary,
          foregroundColor: onPrimary,
          minimumSize: const Size(48, 48),
          shape: shape,
          elevation: 0,
          textStyle: const TextStyle(
            fontFamily: sans,
            fontSize: 16,
            fontWeight: FontWeight.w700,
          ),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: text,
          minimumSize: const Size(48, 48),
          shape: shape,
          side: BorderSide(color: outline),
          textStyle: const TextStyle(
            fontFamily: sans,
            fontSize: 16,
            fontWeight: FontWeight.w700,
          ),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: surface,
        indicatorColor: selection,
        elevation: 0,
        height: 65,
        labelTextStyle: const WidgetStatePropertyAll(
          TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
        ),
      ),
    );
  }
}
