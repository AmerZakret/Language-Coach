import 'package:flutter/material.dart';
import 'package:lingua_ai/services/theme_service.dart';
import 'lugani_tokens.dart';

class AppTheme {
  static const cream = Color(0xFFFFFCF8);
  static const ink = Color(0xFF352217);
  static const navy = Color(0xFF17181A);
  static const ivory = Color(0xFFFFF6EC);
  static const mint = Color(0xFFA4CA91);
  static const orange = Color(0xFFFF8029);
  static const primaryColor = Color(0xFFA64609);
  static const primaryFill = Color(0xFFFF8029);
  static const secondaryColor = primaryColor;
  static const accentColor = primaryColor;
  static const destructive = Color(0xFFA93637);

  static ({Color ink, Color surface}) skill(String name) {
    final (foreground, background) = switch ((name, _dark)) {
      ('chat', true) => (0xFFDBCAFF, 0xFF362C50),
      ('chat', false) => (0xFF58438B, 0xFFECE5FB),
      ('writing', true) => (0xFFFFD28D, 0xFF423523),
      ('writing', false) => (0xFF734A12, 0xFFFFF0D8),
      ('speaking', true) => (0xFFA1E6F2, 0xFF203D49),
      ('speaking', false) => (0xFF18596B, 0xFFDFF2F6),
      (_, true) => (0xFFA4CA91, 0xFF263E37),
      _ => (0xFF285B47, 0xFFE2F1E7),
    };
    return (ink: Color(foreground), surface: Color(background));
  }

  static const errorColor = Color(0xFF8F3029);
  static const sans = 'Plus Jakarta Sans';
  static const serif = 'Nunito';
  static const scriptFallbacks = ['Noto Sans Arabic'];

  static bool get _dark => ThemeService().isDarkMode;
  static Color get surfaceColor =>
      _dark ? const Color(0xFF232426) : const Color(0xFFFFFEFD);
  static Color get backgroundColor => _dark ? navy : const Color(0xFFFFFCF8);
  static Color get primaryLight =>
      _dark ? const Color(0xFF43322A) : const Color(0xFFFFE8D5);
  static Color get textPrimary => _dark ? ivory : ink;
  static Color get textSecondary =>
      _dark ? const Color(0xFFC6C4C0) : const Color(0xFF785F50);
  static Color get border =>
      _dark ? const Color(0xFF888480) : const Color(0xFF927666);
  static Color get divider =>
      _dark ? const Color(0xFF39393B) : const Color(0xFFE9DECE);
  static Color get action =>
      _dark ? LuganiTokens.dark.accent : LuganiTokens.light.accent;
  static Color get actionFill => _dark ? const Color(0xFFFF913E) : primaryFill;
  static const onActionFill = Color(0xFF24160D);
  static Color get success => _dark ? mint : const Color(0xFF285740);
  static Color get successSurface =>
      _dark ? const Color(0xFF23342B) : const Color(0xFFEFF2E5);
  static Color get warning =>
      _dark ? const Color(0xFFFFD08A) : const Color(0xFF704500);
  static Color get warningSurface =>
      _dark ? const Color(0xFF453419) : const Color(0xFFFFF1D4);
  static Color get error => _dark ? const Color(0xFFFFBEB4) : errorColor;
  static Color get errorSurface =>
      _dark ? const Color(0xFF502E2A) : const Color(0xFFFAEAE6);
  static Color get textPrimaryColor => textPrimary;
  static Color get textSecondaryColor => textSecondary;
  static const cardRadius = LuganiTokens.panelRadius;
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
    fontWeight: FontWeight.w800,
    fontSize: size,
    height: 1.13,
    color: textPrimary,
  );

  static ThemeData get lightTheme => _theme(false);
  static ThemeData get darkTheme => _theme(true);

  static ThemeData _theme(bool dark) {
    final surface = dark ? const Color(0xFF232426) : const Color(0xFFFFFEFD);
    final text = dark ? ivory : ink;
    final primary = dark ? LuganiTokens.dark.accent : LuganiTokens.light.accent;
    final fill = dark ? const Color(0xFFFF913E) : primaryFill;
    const onFill = onActionFill;
    final onPrimary = dark ? onFill : Colors.white;
    final outline = dark ? const Color(0xFF888480) : const Color(0xFF927666);
    final selection = dark ? const Color(0xFF43322A) : const Color(0xFFFFE8D5);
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
          onSurfaceVariant: dark
              ? const Color(0xFFC6C4C0)
              : const Color(0xFF785F50),
          surfaceContainerLowest: dark ? navy : Colors.white,
          surfaceContainerLow: dark ? surface : const Color(0xFFFFFCF8),
          surfaceContainer: dark
              ? const Color(0xFF292A2C)
              : const Color(0xFFF8F1E9),
          surfaceContainerHigh: dark
              ? const Color(0xFF2C2D2E)
              : const Color(0xFFF1E9DF),
          surfaceContainerHighest: dark
              ? const Color(0xFF303133)
              : const Color(0xFFEEE3D7),
          outlineVariant: dark
              ? const Color(0xFF39393B)
              : const Color(0xFFE9DECE),
          outline: outline,
          primaryContainer: selection,
          onPrimaryContainer: text,
          secondaryContainer: selection,
          onSecondaryContainer: text,
          error: dark ? const Color(0xFFFFBEB4) : errorColor,
          onError: dark ? const Color(0xFF421613) : Colors.white,
          errorContainer: dark
              ? const Color(0xFF502E2A)
              : const Color(0xFFFAEAE6),
          onErrorContainer: dark ? const Color(0xFFFFBEB4) : errorColor,
        );
    final base = ThemeData(
      useMaterial3: true,
      extensions: [dark ? LuganiTokens.dark : LuganiTokens.light],
      colorScheme: scheme,
      fontFamily: sans,
      fontFamilyFallback: scriptFallbacks,
      scaffoldBackgroundColor: dark ? navy : const Color(0xFFFFFCF8),
    );
    TextStyle title(TextStyle? style) => (style ?? const TextStyle()).copyWith(
      fontFamily: serif,
      fontWeight: FontWeight.w800,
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
      dividerColor: dark ? const Color(0xFF39393B) : const Color(0xFFE9DECE),
      focusColor: primary.withValues(alpha: .26),
      textSelectionTheme: TextSelectionThemeData(
        cursorColor: primary,
        selectionColor: selection,
        selectionHandleColor: primary,
      ),
      dialogTheme: DialogThemeData(backgroundColor: surface),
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
          backgroundColor: fill,
          foregroundColor: onFill,
          minimumSize: const Size(48, 48),
          visualDensity: VisualDensity.standard,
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
          backgroundColor: fill,
          foregroundColor: onFill,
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
          visualDensity: VisualDensity.standard,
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
