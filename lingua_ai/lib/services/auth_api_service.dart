import 'dart:convert';
import 'backend_http.dart' as http;
import '../core/config/api_config.dart';
import 'api_response.dart';

/// An authentication response the server rejected. Screens map [statusCode]
/// to fixed copy; [message] keeps the previous text for existing callers.
class AuthRequestException implements Exception {
  const AuthRequestException(this.statusCode, this.message);
  final int statusCode;
  final String message;
  @override
  String toString() => 'Exception: $message';
}

String _serverMessage(String body, String fallback) {
  try {
    final data = json.decode(body);
    final message = data is Map<String, dynamic> ? data['message'] : null;
    if (message is String) return message;
    if (message is List && message.isNotEmpty) return message.join(', ');
  } catch (_) {
    // Non-JSON error bodies keep the fallback.
  }
  return fallback;
}

class AuthApiService {
  Map<String, dynamic> _parseSession(dynamic data) {
    if (data is! Map<String, dynamic> || data['access_token'] is! String ||
        (data['access_token'] as String).trim().isEmpty) {
      throw const FormatException('Authentication returned an incomplete session');
    }
    parsePublicUser(data['user']);
    return data;
  }

  Future<Map<String, dynamic>> login(String email, String password) async {
    try {
      final response = await http.post(
        Uri.parse('${ApiConfig.baseUrl}${ApiConfig.authLogin}'),
        headers: {'Content-Type': 'application/json'},
        body: json.encode({
          'email': email,
          'password': password,
        }),
      );

      if (response.statusCode == 201 || response.statusCode == 200) {
        return _parseSession(json.decode(response.body));
      } else {
        throw AuthRequestException(response.statusCode, _serverMessage(response.body, 'Failed to login'));
      }
    } catch (e) {
      rethrow;
    }
  }

  Future<Map<String, dynamic>> register(String name, String email, String password) async {
    try {
      final response = await http.post(
        Uri.parse('${ApiConfig.baseUrl}${ApiConfig.authRegister}'),
        headers: {'Content-Type': 'application/json'},
        body: json.encode({
          'name': name,
          'email': email,
          'password': password,
        }),
      );

      if (response.statusCode == 201 || response.statusCode == 200) {
        final data = json.decode(response.body);
        final user = data is Map<String, dynamic> ? data['user'] : null;
        final id = user is Map<String, dynamic> ? user['id'] : null;
        final token = data is Map<String, dynamic> ? data['access_token'] : null;
        if (id is! String ||
            !RegExp(r'^[a-f\d]{24}$', caseSensitive: false).hasMatch(id) ||
            token is! String || token.trim().isEmpty) {
          throw const FormatException(
              'Registration returned an incomplete authentication session');
        }
        return _parseSession(data);
      } else {
        throw AuthRequestException(response.statusCode, _serverMessage(response.body, 'Failed to register'));
      }
    } catch (e) {
      rethrow;
    }
  }

  Future<Map<String, dynamic>> loginGuest() async {
    try {
      final response = await http.post(
        Uri.parse('${ApiConfig.baseUrl}${ApiConfig.authGuest}'),
        headers: {'Content-Type': 'application/json'},
      );

      if (response.statusCode == 201 || response.statusCode == 200) {
        return _parseSession(json.decode(response.body));
      } else {
        throw Exception('Failed to login as guest');
      }
    } catch (e) {
      rethrow;
    }
  }
}
