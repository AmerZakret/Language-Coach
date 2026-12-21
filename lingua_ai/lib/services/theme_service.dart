import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

class ThemeService extends ChangeNotifier with WidgetsBindingObserver {
  static final ThemeService _instance = ThemeService._internal();

  factory ThemeService() {
    return _instance;
  }

  ThemeService._internal();

  ThemeMode _mode = ThemeMode.light;
  late SharedPreferences _prefs;
  bool _observing = false;

  ThemeMode get mode => _mode;
  bool get isDarkMode => switch (_mode) {
    ThemeMode.dark => true,
    ThemeMode.light => false,
    ThemeMode.system =>
      WidgetsBinding.instance.platformDispatcher.platformBrightness ==
          Brightness.dark,
  };

  Future<void> init() async {
    _prefs = await SharedPreferences.getInstance();
    _mode = switch (_prefs.getString('lugani_theme_mode')) {
      'system' => ThemeMode.system,
      'dark' => ThemeMode.dark,
      'light' => ThemeMode.light,
      _ =>
        _prefs.getBool('is_dark_mode') == true
            ? ThemeMode.dark
            : ThemeMode.light,
    };
    if (!_observing) {
      WidgetsBinding.instance.addObserver(this);
      _observing = true;
    }
  }

  Future<void> toggleTheme() => setDarkMode(!isDarkMode);

  Future<void> setDarkMode(bool value) =>
      setMode(value ? ThemeMode.dark : ThemeMode.light);

  Future<void> setMode(ThemeMode value) async {
    if (_mode == value) return;
    _mode = value;
    notifyListeners();
    await _prefs.setString('lugani_theme_mode', value.name);
    if (value != ThemeMode.system) {
      await _prefs.setBool('is_dark_mode', value == ThemeMode.dark);
    }
  }

  @override
  void didChangePlatformBrightness() {
    if (_mode == ThemeMode.system) notifyListeners();
  }
}
