import 'dart:convert';
import '../core/config/api_config.dart';
import 'api_response.dart';
import 'auth_service.dart';
import 'backend_http.dart' as http;

class PracticeAvailability {
  final bool available;
  final bool externalFeedback;
  const PracticeAvailability({this.available = false, this.externalFeedback = false});

  static Future<PracticeAvailability> check({bool pronunciation = false}) async {
    final auth = AuthService();
    final token = auth.token;
    if (token.isEmpty) return const PracticeAvailability();
    final session = auth.captureSession();
    final practice = pronunciation ? 'pronunciation' : 'ai-coach';
    try {
      final uri = Uri.parse('${ApiConfig.baseUrl}/$practice/availability');
      final response = await apiRequest(
        () => http.get(uri, headers: {'Authorization': 'Bearer $token'})
          .timeout(const Duration(seconds: 5)), session);
      final data = jsonDecode(response.body);
      return PracticeAvailability(
        available: session.isDataCurrent && data is Map && data['available'] == true,
        externalFeedback: session.isDataCurrent && data is Map && data['externalFeedback'] == true,
      );
    } catch (_) {
      return const PracticeAvailability();
    }
  }
}
