import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:audioplayers/audioplayers.dart';
import 'package:shared_preferences/shared_preferences.dart';

enum LuganiFeedback {
  tap,
  select,
  toggle,
  confirm,
  correct,
  incorrect,
  progress,
  lessonComplete,
  achievement,
  levelUp,
  streak,
  notification,
}

class SoundService extends ChangeNotifier {
  static final SoundService _instance = SoundService._internal();
  factory SoundService() => _instance;
  SoundService._internal();

  static const _events = <LuganiFeedback, ({String file, int strength})>{
    LuganiFeedback.tap: (file: 'click', strength: 0),
    LuganiFeedback.select: (file: 'click', strength: 0),
    LuganiFeedback.toggle: (file: 'click', strength: 0),
    LuganiFeedback.confirm: (file: 'correct', strength: 1),
    LuganiFeedback.correct: (file: 'correct', strength: 1),
    LuganiFeedback.incorrect: (file: 'wrong', strength: 1),
    LuganiFeedback.progress: (file: 'click', strength: 0),
    LuganiFeedback.lessonComplete: (file: 'completion', strength: 2),
    LuganiFeedback.achievement: (file: 'achievement', strength: 2),
    LuganiFeedback.levelUp: (file: 'achievement', strength: 2),
    LuganiFeedback.streak: (file: 'completion', strength: 2),
    LuganiFeedback.notification: (file: 'wrong', strength: 1),
  };

  AudioPlayer? _player;
  Future<void> _audioTail = Future<void>.value();
  final _media = <Object>{};
  bool _isSoundEnabled = true;
  bool _haptics = false;
  bool _reduced = false;
  int _generation = 0;
  late SharedPreferences _prefs;
  final _clock = Stopwatch()..start();
  LuganiFeedback? _previous;
  int _last = -1000;

  Future<void> init() async {
    _prefs = await SharedPreferences.getInstance();
    _isSoundEnabled = _prefs.getBool('sound_enabled') ?? true;
    _haptics = _prefs.getBool('lugani_haptics') ?? false;
    _reduced = _prefs.getBool('lugani_reduced_motion') ?? false;
    notifyListeners();
  }

  bool get isSoundEnabled => _isSoundEnabled;
  bool get hapticsEnabled => _haptics;
  bool get reducedMotion => _reduced;

  Future<void> toggleSound({bool quiet = false}) async {
    _isSoundEnabled = !_isSoundEnabled;
    if (!_isSoundEnabled) await stop();
    await _prefs.setBool('sound_enabled', _isSoundEnabled);
    notifyListeners();
    if (!quiet) await feedback(LuganiFeedback.toggle);
  }

  Future<void> toggleHaptics({bool quiet = false}) async {
    _haptics = !_haptics;
    await _prefs.setBool('lugani_haptics', _haptics);
    notifyListeners();
    if (!quiet) await feedback(LuganiFeedback.toggle);
  }

  Future<void> toggleReducedMotion({bool quiet = false}) async {
    _reduced = !_reduced;
    await _prefs.setBool('lugani_reduced_motion', _reduced);
    notifyListeners();
    if (!quiet) await feedback(LuganiFeedback.toggle);
  }

  Future<void> playCorrect() => feedback(LuganiFeedback.correct);
  Future<void> playWrong() => feedback(LuganiFeedback.incorrect);

  Future<void> beginMedia(Object owner) {
    _media.add(owner);
    return stop();
  }

  void endMedia(Object owner) {
    _media.remove(owner);
  }

  Future<void> _queueAudio(Future<void> Function() work) {
    _audioTail = _audioTail.then((_) => work()).catchError((Object _) {
      // Learning still works without device audio.
    });
    return _audioTail;
  }

  Future<void> stop() async {
    _generation++;
    if (_player == null) return;
    return _queueAudio(() async {
      await _player?.stop();
    });
  }

  Future<void> feedback(LuganiFeedback event, {bool haptic = true}) async {
    if (_media.isNotEmpty || (!_isSoundEnabled && !_haptics)) return;
    final now = _clock.elapsedMilliseconds;
    final next = _events[event]!;
    final previous = _events[_previous];
    final elapsed = now - _last;
    if (previous != null &&
        ((elapsed < 90 &&
                (_previous == event || next.strength <= previous.strength)) ||
            (elapsed < 480 && previous.strength == 2 && next.strength == 2))) {
      return;
    }
    _previous = event;
    _last = now;
    final generation = ++_generation;
    if (_haptics && haptic) {
      try {
        if (next.strength == 0) {
          await HapticFeedback.selectionClick();
        } else {
          await HapticFeedback.lightImpact();
        }
      } catch (_) {
        // Some platforms lack haptics.
      }
    }
    if (!_isSoundEnabled || _generation != generation) return;
    await _queueAudio(() async {
      if (!_isSoundEnabled || _generation != generation || _media.isNotEmpty) {
        return;
      }
      final player = _player ??= AudioPlayer();
      if (player.state == PlayerState.playing) await player.stop();
      if (_generation != generation) return;
      await player.setVolume(next.strength == 0 ? .26 : .48);
      if (_generation != generation) return;
      await player.play(AssetSource('sounds/${next.file}.wav'));
    });
  }
}
