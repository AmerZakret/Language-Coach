import 'package:flutter/material.dart';
import 'package:audioplayers/audioplayers.dart';
import 'package:shared_preferences/shared_preferences.dart';

class SoundService extends ChangeNotifier {
  static final SoundService _instance = SoundService._internal();
  factory SoundService() => _instance;

  final AudioPlayer _correctPlayer = AudioPlayer();
  final AudioPlayer _wrongPlayer = AudioPlayer();

  bool _isSoundEnabled = true;

  SoundService._internal();

  Future<void> init() async {
    final prefs = await SharedPreferences.getInstance();
    _isSoundEnabled = prefs.getBool('sound_enabled') ?? true;
    notifyListeners();
  }

  bool get isSoundEnabled => _isSoundEnabled;

  Future<void> toggleSound() async {
    _isSoundEnabled = !_isSoundEnabled;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('sound_enabled', _isSoundEnabled);
    notifyListeners();
  }

  Future<void> playCorrect() => _play(_correctPlayer, 'sounds/correct.wav');

  Future<void> playWrong() => _play(_wrongPlayer, 'sounds/wrong.wav');

  Future<void> _play(AudioPlayer player, String path) async {
    if (!_isSoundEnabled) return;
    try {
      if (player.state == PlayerState.playing) await player.stop();
      await player.play(AssetSource(path));
    } catch (e) {
      debugPrint('Could not play the lesson feedback sound: $e');
    }
  }
}
