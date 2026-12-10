import '../core/localization/target_language.dart';
import 'dart:convert';
import 'backend_http.dart' as http;
import '../core/config/api_config.dart';
import '../models/flashcard.dart';
import 'auth_service.dart';
import 'api_response.dart';
import 'sync_retry_policy.dart';

/// A replay receipt may acknowledge a resource that was subsequently deleted.
/// Such an acknowledgement is not a complete card.
class FlashcardMutationResult {
  final String id;
  final Flashcard? card;
  const FlashcardMutationResult(this.id, [this.card]);
  factory FlashcardMutationResult.fromJson(Map<String, dynamic> data) {
    final id = data['_id'];
    if (id is! String || id.isEmpty) {
      throw const FormatException('Missing flashcard acknowledgement identity');
    }
    if (data.keys.length == 1) return FlashcardMutationResult(id);
    if (data['targetWord'] is! String || data['turkishTranslation'] is! String ||
        data['targetLanguage'] is! String) {
      throw const FormatException('Incomplete flashcard response');
    }
    return FlashcardMutationResult(id, Flashcard.fromJson(data));
  }
}

class FlashcardApiService {
  Future<FlashcardMutationResult> createFlashcard(
    String targetWord,
    String turkishTranslation,
    String targetLanguage, {
    String? nativeLanguage,
    String? nativeTranslation,
    String? exampleSentence,
    String? note,
    required String operationId,
    bool preserveLegacyLanguage = false,
  }) async {
    try {
      final session = AuthService().captureSession();
      final headers = <String, String>{
        'Content-Type': 'application/json',
        'X-Idempotency-Key': operationId,
      };
      final token = AuthService().token;
      if (token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }

      final response = await apiRequest(
          () => http
              .post(
                Uri.parse('${ApiConfig.baseUrl}${ApiConfig.flashcards}'),
                headers: headers,
                body: json.encode({
                  'targetWord': targetWord,
                  'turkishTranslation': turkishTranslation,
                  'targetLanguage': preserveLegacyLanguage
                      ? targetLanguage
                      : TargetLanguage.code(targetLanguage),
                  if (nativeLanguage != null) 'nativeLanguage': nativeLanguage,
                  if (nativeTranslation != null)
                    'nativeTranslation': nativeTranslation,
                  if (exampleSentence != null && exampleSentence.isNotEmpty)
                    'exampleSentence': exampleSentence,
                  if (note != null && note.isNotEmpty) 'note': note,
                }),
              )
              .timeout(replayTimeout),
          session);

      if (response.statusCode == 201 || response.statusCode == 200) {
        return FlashcardMutationResult.fromJson(json.decode(response.body));
      } else {
        throw SyncHttpException(response.statusCode);
      }
    } catch (e) {
      rethrow;
    }
  }

  Future<FlashcardMutationResult> updateFlashcard(
    String cardId,
    String? targetWord,
    String? turkishTranslation, {
    String? targetLanguage,
    String? nativeLanguage,
    String? nativeTranslation,
    String? exampleSentence,
    String? note,
    required String operationId,
    bool preserveLegacyLanguage = false,
  }) async {
    try {
      final session = AuthService().captureSession();
      final headers = <String, String>{
        'Content-Type': 'application/json',
        'X-Idempotency-Key': operationId,
      };
      final token = AuthService().token;
      if (token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }

      final response = await apiRequest(
          () => http
              .put(
                Uri.parse(
                    '${ApiConfig.baseUrl}${ApiConfig.flashcards}/$cardId'),
                headers: headers,
                body: json.encode({
                  if (targetWord != null) 'targetWord': targetWord,
                  if (turkishTranslation != null)
                    'turkishTranslation': turkishTranslation,
                  if (targetLanguage != null)
                    'targetLanguage': preserveLegacyLanguage
                        ? targetLanguage
                        : TargetLanguage.code(targetLanguage),
                  if (nativeLanguage != null) 'nativeLanguage': nativeLanguage,
                  if (nativeTranslation != null)
                    'nativeTranslation': nativeTranslation,
                  if (exampleSentence != null)
                    'exampleSentence': exampleSentence,
                  if (note != null) 'note': note,
                }),
              )
              .timeout(replayTimeout),
          session);

      if (response.statusCode == 200) {
        return FlashcardMutationResult.fromJson(json.decode(response.body));
      } else {
        throw SyncHttpException(response.statusCode);
      }
    } catch (e) {
      rethrow;
    }
  }

  Future<void> deleteFlashcard(String cardId, {required String operationId}) async {
    try {
      final session = AuthService().captureSession();
      final headers = <String, String>{};
      headers['X-Idempotency-Key'] = operationId;
      final token = AuthService().token;
      if (token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }

      final response = await apiRequest(
          () => http
              .delete(
                Uri.parse(
                    '${ApiConfig.baseUrl}${ApiConfig.flashcards}/$cardId'),
                headers: headers,
              )
              .timeout(replayTimeout),
          session);

      if (response.statusCode != 200) {
        throw SyncHttpException(response.statusCode);
      }
    } catch (e) {
      rethrow;
    }
  }

  Future<List<Flashcard>> getDueCards({String? targetLanguage}) async {
    try {
      final session = AuthService().captureSession();
      final headers = <String, String>{};
      final token = AuthService().token;
      if (token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }

      var url =
          '${ApiConfig.baseUrl}${ApiConfig.flashcards}/due';
      if (targetLanguage != null && targetLanguage.isNotEmpty) {
        url += '?targetLanguage=${TargetLanguage.code(targetLanguage)}';
      }

      final response = await apiRequest(
          () => http
              .get(
                Uri.parse(url),
                headers: headers,
              )
              .timeout(replayTimeout),
          session);

      if (response.statusCode == 200) {
        final List body = json.decode(response.body);
        return body.map((item) => Flashcard.fromJson(item)).toList();
      } else {
        throw Exception('Failed to fetch due flashcards');
      }
    } catch (e) {
      rethrow;
    }
  }

  Future<List<Flashcard>> getAllCards({String? targetLanguage}) async {
    try {
      final session = AuthService().captureSession();
      final headers = <String, String>{};
      final token = AuthService().token;
      if (token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }

      var url =
          '${ApiConfig.baseUrl}${ApiConfig.flashcards}/all';
      if (targetLanguage != null && targetLanguage.isNotEmpty) {
        url += '?targetLanguage=${TargetLanguage.code(targetLanguage)}';
      }

      final response = await apiRequest(
          () => http
              .get(
                Uri.parse(url),
                headers: headers,
              )
              .timeout(replayTimeout),
          session);

      if (response.statusCode == 200) {
        final List body = json.decode(response.body);
        return body.map((item) => Flashcard.fromJson(item)).toList();
      } else {
        throw Exception('Failed to fetch all flashcards');
      }
    } catch (e) {
      rethrow;
    }
  }

  Future<FlashcardMutationResult> reviewCard(String cardId, int score,
      {required String operationId, int? expectedRevision}) async {
    try {
      final session = AuthService().captureSession();
      final headers = <String, String>{
        'Content-Type': 'application/json',
        'X-Idempotency-Key': operationId,
      };
      final token = AuthService().token;
      if (token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }

      final response = await apiRequest(
          () => http
              .put(
                Uri.parse(
                    '${ApiConfig.baseUrl}${ApiConfig.flashcards}/$cardId/review'),
                headers: headers,
                body: json.encode({
                  'score': score,
                  if (expectedRevision != null) 'expectedRevision': expectedRevision,
                }),
              )
              .timeout(replayTimeout),
          session);

      if (response.statusCode == 200) {
        return FlashcardMutationResult.fromJson(json.decode(response.body));
      } else {
        throw SyncHttpException(response.statusCode);
      }
    } catch (e) {
      rethrow;
    }
  }
}
