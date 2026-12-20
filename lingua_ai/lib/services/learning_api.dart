import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../core/config/api_config.dart';
import 'api_response.dart';
import 'auth_service.dart';
import 'backend_http.dart' as backend;
import 'direct_mutation_evidence.dart';
import 'data_timeline.dart';

typedef LearningJson = Map<String, dynamic>;

class LearningActivity {
  const LearningActivity(
    this.courseId,
    this.unitId,
    this.kind, {
    this.lessonId,
    this.title,
  });
  final String courseId, unitId, kind;
  final String? lessonId, title;
}

class LearningApi {
  LearningApi()
    : _session = AuthService().captureSession(),
      _token = AuthService().token;
  final SessionSnapshot _session;
  final String _token;
  bool get isCurrent => _session.isDataCurrent;
  bool get available => _token.isNotEmpty && isCurrent;
  static const _root = '/progress/learning';
  static String _course(String id) =>
      '$_root/courses/${Uri.encodeComponent(id)}';
  static String _attempt(String id) =>
      '$_root/attempts/${Uri.encodeComponent(id)}';

  Future<dynamic> _request(
    String path, {
    LearningJson? body,
    Map<String, String>? query,
  }) async {
    if (!available) throw StateError('Learning session unavailable');
    final uri = Uri.parse(
      '${ApiConfig.baseUrl}$path',
    ).replace(queryParameters: query);
    final headers = {
      'Authorization': 'Bearer $_token',
      'Content-Type': 'application/json',
    };
    final response = await apiRequest(
      () => body == null
          ? backend.get(uri, headers: headers)
          : DirectMutationEvidence.send(
              method: 'POST',
              path: uri.path,
              payload: body,
              operationId: sha256
                  .convert(utf8.encode('$path:${jsonEncode(body)}'))
                  .toString(),
              dispatch: () =>
                  backend.post(uri, headers: headers, body: jsonEncode(body)),
              // Timeline failures throw at the HTTP boundary before a response
              // reaches this classifier. Ordinary domain denials are terminal.
              acknowledged: (response) =>
                  (response.statusCode >= 200 && response.statusCode < 300) ||
                  const [400, 403, 404, 409].contains(response.statusCode),
            ),
      _session,
    );
    if (!available) throw StateError('Learning session changed');
    return jsonDecode(response.body);
  }

  Future<List<LearningJson>> catalog(
    String language, {
    bool offline = false,
  }) async {
    if (!available) return [];
    final key = DataTimeline().cacheKey(
      'learning_catalog_v1:${_session.ownerNamespace}:$language',
    );
    if (offline) {
      try {
        final prefs = await SharedPreferences.getInstance();
        final raw = prefs.getString(key);
        return raw == null || !available
            ? []
            : (jsonDecode(raw) as List).cast<LearningJson>();
      } catch (_) {
        return [];
      }
    }
    final courses =
        (await _request('$_root/courses', query: {'targetLanguage': language})
                as List)
            .cast<LearningJson>();
    if (available && DataTimeline().lastConfirmedDataTimelineId != null) {
      try {
        final prefs = await SharedPreferences.getInstance();
        if (available) await prefs.setString(key, jsonEncode(courses));
      } catch (_) {
        /* Browsing still works online. */
      }
    }
    return courses;
  }

  Future<void> enroll(String course) async {
    await _request('${_course(course)}/enroll', body: {});
  }

  Future<LearningJson> start(
    LearningActivity activity, [
    String? retryOf,
  ]) async =>
      await _request(
            '${_course(activity.courseId)}/attempts',
            body: {
              'unitId': activity.unitId,
              'kind': activity.kind,
              if (activity.lessonId != null) 'lessonId': activity.lessonId,
              if (retryOf != null) 'retryOf': retryOf,
            },
          )
          as LearningJson;
  Future<LearningJson> answer(
    String id,
    LearningJson exercise,
    int choice,
  ) async =>
      await _request(
            '${_attempt(id)}/answer',
            body: {
              'exerciseId': exercise['id'],
              'revision': exercise['revision'],
              'kind': exercise['kind'],
              'choice': choice,
            },
          )
          as LearningJson;
  Future<LearningJson> finish(String id) async =>
      await _request('${_attempt(id)}/finish', body: {}) as LearningJson;
  Future<List<LearningJson>> history(String course, [String? before]) async =>
      (await _request(
                '${_course(course)}/history',
                query: {if (before != null) 'before': before},
              )
              as List)
          .cast<LearningJson>();
}

String learningScore(int basisPoints) =>
    '${(basisPoints / 100).toStringAsFixed(basisPoints % 100 == 0 ? 0 : 2)}%';
