import 'data_timeline.dart';
import '../core/localization/target_language.dart';
import 'dart:convert';
import 'backend_http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import '../models/lesson.dart';
import '../core/config/api_config.dart';
import '../data/dummy_data.dart';
import 'connectivity_service.dart';

class LessonNotFoundException implements Exception {
  final String id;
  const LessonNotFoundException(this.id);

  @override
  String toString() => 'Lesson not found: $id';
}

class LessonLanguageMismatchException implements Exception {
  const LessonLanguageMismatchException();
}

class LessonApiService {
  Future<List<Lesson>> fetchLessons(String targetLanguage) async {
    final code = TargetLanguage.code(targetLanguage);
    final revision = DataTimeline().revision;
    final cacheKey = DataTimeline().cacheKey('lessons_cache_$targetLanguage');
    try {
      if (ConnectivityService().isOffline) {
        throw Exception('Device is offline');
      }

      final response = await http.get(Uri.parse(
          '${ApiConfig.baseUrl}${ApiConfig.lessons}?targetLanguage=$code'));

      if (response.statusCode == 200) {
        final List<dynamic> data = json.decode(response.body);
        
        // Cache lessons in SharedPreferences
        final prefs = await SharedPreferences.getInstance();
        if (revision != DataTimeline().revision) throw const TimelineRecoveryRequired();
        await prefs.setString(cacheKey, response.body);
        if (revision != DataTimeline().revision) throw const TimelineRecoveryRequired();

        return data.map((json) => Lesson.fromJson(json))
            .where((lesson) => lesson.targetLanguage == code).toList();
      } else {
        throw Exception('Failed to load lessons from server');
      }
    } on TimelineRecoveryRequired {
      rethrow;
    } catch (e) {
      // Fallback to cached lessons
      final prefs = await SharedPreferences.getInstance();
      final cachedJson = prefs.getString(cacheKey);
      if (cachedJson != null) {
        try {
          final List<dynamic> data = json.decode(cachedJson);
          return data.map((json) => Lesson.fromJson(json))
              .where((lesson) => lesson.targetLanguage == code).toList();
        } catch (_) {}
      }
      
      // Fallback to dummy data if cache is empty
      return DummyData.getLessons(code);
    }
  }

  Future<Lesson> fetchLessonById(String id, {String? targetLanguage}) async {
    if (id.isEmpty || id == '.' || id == '..' || id.contains(RegExp(r'[/\\]'))) {
      throw LessonNotFoundException(id);
    }
    final code = targetLanguage == null ? null : TargetLanguage.code(targetLanguage);
    Lesson scoped(Lesson lesson) {
      if (code != null && lesson.targetLanguage != code) {
        throw const LessonLanguageMismatchException();
      }
      return lesson;
    }
    final timeline = DataTimeline();
    final revision = timeline.revision;
    final cacheKey = timeline.cacheKey('lesson_details_${Uri.encodeComponent(id)}');
    try {
      if (ConnectivityService().isOffline) {
        throw Exception('Device is offline');
      }

      final response = await http
          .get(Uri.parse('${ApiConfig.baseUrl}${ApiConfig.lessons}/${Uri.encodeComponent(id)}'));

      if (response.statusCode == 200) {
        final lesson = scoped(_parseDetails(json.decode(response.body), id));
        if (revision != timeline.revision) throw const TimelineRecoveryRequired();
        try {
          final prefs = await SharedPreferences.getInstance();
          if (revision == timeline.revision) await prefs.setString(cacheKey, response.body);
        } catch (_) {
          // Keep the online lesson if the cache is unavailable.
        }
        if (revision != timeline.revision) throw const TimelineRecoveryRequired();
        return lesson;
      } else if (response.statusCode == 404) {
        try {
          final prefs = await SharedPreferences.getInstance();
          if (revision == timeline.revision) await prefs.remove(cacheKey);
        } catch (_) {
          // The server's response remains authoritative.
        }
        throw LessonNotFoundException(id);
      } else {
        throw Exception('Failed to load lesson details');
      }
    } on LessonNotFoundException {
      rethrow;
    } on LessonLanguageMismatchException {
      rethrow;
    } on FormatException {
      rethrow;
    } on TimelineRecoveryRequired {
      rethrow;
    } catch (e) {
      // Fallback: search in cached lessons first
      try {
        final prefs = await SharedPreferences.getInstance();
        final cached = prefs.getString(cacheKey);
        if (revision == timeline.revision && cached != null) {
          try {
            return scoped(_parseDetails(json.decode(cached), id));
          } on FormatException {
            // Continue to the existing catalog and bundled fallbacks.
          }
        }
        for (final key in prefs.getKeys()) {
          if (key.startsWith('lessons_cache_') && key.endsWith('_timeline_${DataTimeline().lastConfirmedDataTimelineId}')) {
            final cachedJson = prefs.getString(key);
            if (cachedJson != null) {
              final List<dynamic> data = json.decode(cachedJson);
              final match = data.firstWhere(
                (item) => item['id'] == id &&
                    item['questions'] is List &&
                    (item['questions'] as List).isNotEmpty,
                orElse: () => null,
              );
              if (match != null) {
                return scoped(_parseDetails(match, id));
              }
            }
          }
        }
      } on LessonLanguageMismatchException {
        rethrow;
      } catch (_) {}

      // Fallback to dummy data by finding the lesson in the local list
      final localLessons = DummyData.getAllLessons();
      for (final lesson in localLessons) {
        if (lesson.id == id && lesson.questions.isNotEmpty) return scoped(lesson);
      }
      throw LessonNotFoundException(id);
    }
  }

  Lesson _parseDetails(Map<String, dynamic> json, String id) {
    final lesson = Lesson.fromJson(json);
    if (lesson.id != id || lesson.questions.isEmpty) {
      throw const FormatException('Invalid lesson details');
    }
    return lesson;
  }
}
