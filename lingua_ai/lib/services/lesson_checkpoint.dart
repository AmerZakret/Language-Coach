import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../models/lesson.dart';
import 'data_timeline.dart';
import 'progress_epoch.dart';

class LessonCheckpoint {
  const LessonCheckpoint({
    this.index = 0,
    this.selected,
    this.submitted = false,
    this.score = 0,
  });

  final int index;
  final int? selected;
  final bool submitted;
  final int score;
}

class LessonCheckpointStore {
  const LessonCheckpointStore(this._prefs, this.owner);
  final SharedPreferences _prefs;
  final String owner;

  String _key(Lesson lesson) => DataTimeline().cacheKey(
    'lesson_checkpoint_v1:${jsonEncode([owner, ProgressEpoch.read(_prefs, owner), lesson.targetLanguage, lesson.id])}',
  );

  String _fingerprint(Lesson lesson) => sha256
      .convert(
        utf8.encode(
          jsonEncode(lesson.questions.map((q) => q.toJson()).toList()),
        ),
      )
      .toString();

  Map<String, dynamic>? _read(Lesson lesson) {
    try {
      final raw = _prefs.getString(_key(lesson));
      if (raw == null) return null;
      return jsonDecode(raw) as Map<String, dynamic>;
    } catch (_) {
      return null;
    }
  }

  int updatedAt(Lesson lesson) {
    final timestamp = _read(lesson)?['updatedAt'];
    return timestamp is int ? timestamp : 0;
  }

  double displayProgress(Lesson lesson) {
    final raw = _read(lesson);
    final index = raw?['index'];
    final total = lesson.questionCount ?? lesson.questions.length;
    if (index is! int || index < 0 || total < 1) return 0;
    return ((index + (raw?['submitted'] == true ? 1 : 0)) / total).clamp(
      0.0,
      1.0,
    );
  }

  LessonCheckpoint? restore(Lesson lesson) {
    final raw = _read(lesson);
    if (raw == null || raw['questionSet'] != _fingerprint(lesson)) return null;
    final index = raw['index'];
    final score = raw['score'];
    final selected = raw['selected'];
    final submitted = raw['submitted'];
    if (index is! int ||
        index < 0 ||
        index >= lesson.questions.length ||
        submitted is! bool ||
        score is! int ||
        score < 0 ||
        score > index + (submitted ? 1 : 0)) {
      return null;
    }
    if (selected == null
        ? submitted
        : selected is! int ||
              selected < 0 ||
              selected >= lesson.questions[index].options.length) {
      return null;
    }
    return LessonCheckpoint(
      index: index,
      selected: selected as int?,
      submitted: submitted,
      score: score,
    );
  }

  Future<bool> save(Lesson lesson, LessonCheckpoint? checkpoint) async {
    try {
      final key = _key(lesson);
      if (checkpoint == null) {
        return await _prefs.remove(key);
      }
      return await _prefs.setString(
        key,
        jsonEncode({
          'index': checkpoint.index,
          'selected': checkpoint.selected,
          'submitted': checkpoint.submitted,
          'score': checkpoint.score,
          'questionSet': _fingerprint(lesson),
          'updatedAt': DateTime.now().millisecondsSinceEpoch,
        }),
      );
    } catch (_) {
      // The active exercise remains usable when local storage is unavailable.
      return false;
    }
  }
}
