import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:http_parser/http_parser.dart';
import 'backend_http.dart' as http;
import '../core/config/api_config.dart';
import '../core/localization/target_language.dart';
import '../models/pronunciation_assessment_result.dart';
import 'auth_service.dart';
import 'api_response.dart';

class PronunciationService {
  static const _maximumBytes = 10 * 1024 * 1024;

  Future<PronunciationAssessmentResult> assessPronunciation({
    required String audioPath,
    required String targetText,
    required String targetLanguage,
    bool Function()? isCurrent,
    String? nativeTranslation,
    String? nativeLanguage,
    String? sourceType,
  }) async {
    final auth = AuthService();
    final session = auth.captureSession();
    final token = auth.token;
    if (token.isEmpty) {
      throw const ApiException(ApiFailure.unauthorized, 'Sign in to submit a recording.', 401);
    }
    final request = http.MultipartRequest('POST',
      Uri.parse('${ApiConfig.baseUrl}${ApiConfig.pronunciationAssess}'));
    request.followRedirects = false;
    request.headers['Authorization'] = 'Bearer $token';
    request.fields['targetText'] = targetText.trim();
    request.fields['targetLanguage'] = TargetLanguage.code(targetLanguage);
    if (nativeTranslation != null && nativeTranslation.isNotEmpty) {
      request.fields['nativeTranslation'] = nativeTranslation;
    }
    if (nativeLanguage != null && nativeLanguage.isNotEmpty) {
      request.fields['nativeLanguage'] = nativeLanguage;
    }
    if (sourceType != null && sourceType.isNotEmpty) {
      request.fields['sourceType'] = sourceType;
    }

    if (kIsWeb && !audioPath.startsWith('blob:')) {
      throw const FormatException('Invalid recording');
    }
    final media = kIsWeb ? await http.getMedia(Uri.parse(audioPath)) : null;
    final file = kIsWeb ? null : File(audioPath);
    if (file != null && await file.length() > _maximumBytes) {
      throw const FormatException('Recording is too large');
    }
    final bytes = media?.bodyBytes ?? await file!.readAsBytes();
    if (bytes.isEmpty || bytes.length > _maximumBytes) {
      throw const FormatException('Invalid recording size');
    }

    final mime = media?.headers['content-type']?.split(';').first ?? 'audio/mp4';
    final extension = const {'audio/mp4': 'm4a', 'audio/webm': 'webm',
      'audio/ogg': 'ogg', 'audio/opus': 'opus'}[mime];
    if (extension == null) throw const FormatException('Unsupported recording format');
    request.files.add(http.MultipartFile.fromBytes('audio', bytes, filename: 'audio.$extension',
      contentType: MediaType.parse(mime)));

    final response = await apiRequest(() {
      if (!session.isDataCurrent || isCurrent?.call() == false) {
        throw const ApiException(ApiFailure.unauthorized, 'Recording session ended.');
      }
      return http.sendMultipart(request).timeout(const Duration(seconds: 95));
    }, session);
    return PronunciationAssessmentResult.fromJson(json.decode(response.body));
  }
}
