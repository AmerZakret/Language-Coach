import 'dart:convert';

import '../core/config/api_config.dart';
import 'api_response.dart';
import 'auth_service.dart';
import 'backend_http.dart' as http;
import 'data_timeline.dart';

class BetaApi {
  static Future<Map<String, dynamic>> _write(
      String path, {Map<String, Object>? body, String method = 'POST'}) async {
    final auth = AuthService();
    final original = auth.captureSession();
    final bearer = auth.token;
    if (path != '/auth/recovery' && bearer.isEmpty) {
      throw const ApiException(ApiFailure.unauthorized, 'Sign in required.');
    }
    final timeline = DataTimeline();
    await timeline.load();
    final previousTimeline = timeline.lastConfirmedDataTimelineId;
    await timeline.ensureFresh();
    if (!original.isCurrent || (previousTimeline != null && !original.isDataCurrent)) {
      throw StateError('Session changed');
    }
    final session = auth.captureSession();
    final uri = Uri.parse('${ApiConfig.baseUrl}$path');
    final headers = {
      'Content-Type': 'application/json',
      if (bearer.isNotEmpty && path != '/auth/recovery') 'Authorization': 'Bearer $bearer',
    };
    final response = await DataTimeline.replay(timeline.lastConfirmedDataTimelineId, () =>
      apiRequest(() {
        if (!session.isDataCurrent) throw StateError('Session changed');
        switch (method) {
          case 'PUT': return http.put(uri, headers: headers);
          case 'DELETE': return http.delete(uri, headers: headers);
          default: return http.post(uri, headers: headers, body: body == null ? null : jsonEncode(body));
        }
      }, session));
    return jsonDecode(response.body) as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> _read(String path) async {
    final auth = AuthService();
    final session = auth.captureSession();
    final uri = Uri.parse('${ApiConfig.baseUrl}$path');
    final response = await apiRequest(() => http.get(uri, headers: {
      'Authorization': 'Bearer ${auth.token}',
    }), session);
    if (!session.isDataCurrent) throw StateError('Session changed');
    return jsonDecode(response.body) as Map<String, dynamic>;
  }

  static Future<void> logout() async {
    if ((await _write('/auth/logout'))['revoked'] != true) throw StateError('Logout was not acknowledged');
  }

  static Future<String> recovery(String email) async =>
    (await _write('/auth/recovery', body: {'email': email}))['reference'] as String;

  static Future<bool> deletionPending() async => (await _read('/auth/deletion'))['status'] == 'pending';

  static Future<void> deleteAccount(String? password) async {
    if ((await _write('/auth/deletion', body: password == null ? {'confirmGuestRemoval': true} : {'password': password}))['status'] != 'pending') {
      throw StateError('Deletion request was not acknowledged');
    }
  }

  static Future<void> report(String kind, String target, String reason, String explanation) async {
    if ((await _write('/beta/reports', body: {
      'kind': kind, 'target': target, 'reason': reason,
      if (explanation.trim().isNotEmpty) 'explanation': explanation.trim(),
    }))['submitted'] != true) { throw StateError('Report was not acknowledged'); }
  }

  static Future<List<Map<String, dynamic>>> blocks() async =>
    ((await _read('/beta/blocks'))['items'] as List).cast<Map<String, dynamic>>();

  static Future<void> block(String id, bool blocked) async {
    if ((await _write('/beta/blocks/${Uri.encodeComponent(id)}', method: blocked ? 'PUT' : 'DELETE'))['blocked'] != blocked) {
      throw StateError('Block change was not acknowledged');
    }
  }
}
