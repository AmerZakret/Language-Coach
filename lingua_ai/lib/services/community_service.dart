import 'online_intent_dispatch.dart';
import 'online_intent_service.dart';
import 'mutation_request.dart';
import '../core/localization/target_language.dart';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'backend_http.dart' as http;
import 'package:http_parser/http_parser.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../core/config/api_config.dart';
import '../models/community_post.dart';
import 'auth_service.dart';
import 'api_response.dart';
import 'connectivity_service.dart';
import 'community_feed_cache.dart';

typedef CommunityFeedPage = ({List<CommunityPost> items, String? nextCursor});

class CommunityService {
  CommunityService({Future<PreparedMultipartMutation> Function(http.MultipartRequest)? prepareUpload})
      : _prepareUpload = prepareUpload ?? PreparedMultipartMutation.prepare;
  final Future<PreparedMultipartMutation> Function(http.MultipartRequest) _prepareUpload;
  final _intents = MutationIntents();
  final _uploads = <String, Future<PreparedMultipartMutation>>{};
  final _uploadPayloads = <String, String>{};
  void _bindUpload(String key, String payload) {
    final previous = _uploadPayloads[key];
    if (previous != null && previous != payload) {
      throw const ApiException(ApiFailure.client,
          'Operation key payload changed', 409, false, 'IDEMPOTENCY_CONFLICT');
    }
    _uploadPayloads[key] = payload;
  }

  static final Map<String, int> _feedVersions = {};
  void _requireSession(SessionSnapshot session, [bool Function()? isCurrent]) {
    if (!session.isDataCurrent || (isCurrent != null && !isCurrent())) {
      throw StateError('Community session or query changed');
    }
    if (session.ownerNamespace == 'local_guest' ||
        AuthService().token.isEmpty) {
      throw const ApiException(ApiFailure.client, 'Sign in to use Community.');
    }
  }

  Future<void> _invalidate(SessionSnapshot session,
      {String? postId, String? language, bool Function()? isCurrent}) async {
    _requireSession(session, isCurrent);
    _feedVersions[session.ownerNamespace] =
        (_feedVersions[session.ownerNamespace] ?? 0) + 1;
    final prefs = await SharedPreferences.getInstance();
    if (!session.isDataCurrent || isCurrent?.call() == false) return;
    await CommunityFeedCache.invalidate(prefs, session.ownerNamespace,
        postId: postId,
        language: language,
        isCurrent: () => session.isDataCurrent && (isCurrent?.call() ?? true));
  }

  Future<CommunityFeedPage> fetchPage({String? language, String? cursor,
      required bool Function() isCurrent, void Function()? onRecoveryIssue}) async {
    final auth = AuthService();
    final session = auth.captureSession();
    _requireSession(session, isCurrent);
    if (ConnectivityService().isOffline) {
      throw const ApiException(ApiFailure.network, 'Device is offline');
    }
    if (cursor == null) {
      try { await recoverOnlineIntents('community'); } catch (_) { onRecoveryIssue?.call(); }
    }
    _requireSession(session, isCurrent);
    final query = CommunityQuery(session.ownerNamespace, language: language, page: 1, limit: 50);
    final uri = Uri.parse('${ApiConfig.baseUrl}${ApiConfig.communityPosts}').replace(queryParameters: {
      'cursor': cursor ?? 'start', 'limit': '50',
      if (query.language != 'All') 'language': query.language,
    });
    final token = auth.token;
    final response = await apiRequest(() => http.get(uri, headers: {'Authorization': 'Bearer $token'}), session);
    _requireSession(session, isCurrent);
    final result = jsonDecode(response.body);
    if (!CommunityFeedCache.validPayload(result, query)) throw const FormatException('Malformed Community feed');
    final data = result as Map<String, dynamic>;
    final next = data['nextCursor'];
    if (next != null && (next is! String || !RegExp(r'^\d{13}:[a-f0-9]{24}$').hasMatch(next))) {
      throw const FormatException('Malformed Community cursor');
    }
    return (items: (data['items'] as List).map((item) => CommunityPost.fromJson(item)).toList(),
      nextCursor: next as String?);
  }

  Future<List<CommunityPost>> fetchPosts(
      {String? language,
      int page = 1,
      int limit = 50,
      bool Function()? isCurrent, void Function()? onRecoveryIssue}) async {
    final session = AuthService().captureSession();
    try { await recoverOnlineIntents('community'); }
    catch (_) { onRecoveryIssue?.call(); }
    final version = _feedVersions[session.ownerNamespace] ?? 0;
    final viewCurrent = isCurrent;
    isCurrent = () =>
        (viewCurrent == null || viewCurrent()) &&
        version == (_feedVersions[session.ownerNamespace] ?? 0);
    _requireSession(session, isCurrent);
    final query = CommunityQuery(session.ownerNamespace,
        language: language, page: page, limit: limit);
    final token = AuthService().token;
    try {
      if (ConnectivityService().isOffline) {
        throw const ApiException(ApiFailure.network, 'Device is offline');
      }
      final uri = Uri.parse('${ApiConfig.baseUrl}${ApiConfig.communityPosts}')
          .replace(queryParameters: {
        'page': '$page',
        'limit': '$limit',
        if (query.language != 'All') 'language': query.language,
      });
      final response = await apiRequest(() {
        _requireSession(session, isCurrent);
        return http.get(uri, headers: {'Authorization': 'Bearer $token'});
      }, session);
      _requireSession(session, isCurrent);
      final decoded = jsonDecode(response.body);
      if (!CommunityFeedCache.validPayload(decoded, query)) {
        throw const FormatException('Malformed Community feed');
      }
      final prefs = await SharedPreferences.getInstance();
      _requireSession(session, isCurrent);
      await CommunityFeedCache.write(
          prefs, query, decoded as Map<String, dynamic>);
      _requireSession(session, isCurrent);
      return (decoded['items'] as List)
          .map((item) => CommunityPost.fromJson(item))
          .toList();
    } catch (error) {
      // Only a current owner's network/offline failure permits cache fallback.
      // Unauthorized, server, client and malformed responses remain failures.
      if (error is! ApiException || error.kind != ApiFailure.network) rethrow;
      final prefs = await SharedPreferences.getInstance();
      _requireSession(session, isCurrent);
      final cached = CommunityFeedCache.read(prefs, query);
      if (cached == null) rethrow;
      return (cached['items'] as List)
          .map((item) => CommunityPost.fromJson(item))
          .toList();
    }
  }

  Future<CommunityPost> createPost({
    required String learningLanguage,
    bool acceptedRules = false,
    String? text,
    String? imagePath,
    String? imageName,
    SessionSnapshot? expectedSession,
    String? operationId,
    bool Function()? isCurrent,
  }) async {
    try {
      final session = expectedSession ?? AuthService().captureSession();
      _requireSession(session);
      final target = TargetLanguage.code(learningLanguage);
      final imageSubtype = _getFileExtension(imageName ?? imagePath ?? '');
      final fields = <String, String>{'learningLanguage': target,
        if (acceptedRules) 'acceptedRules': 'community-v1',
        if (text?.trim().isNotEmpty == true) 'text': text!.trim()};
      final intent = await OnlineIntentService.beginCommunityCreate(target, fields,
          operationId: operationId,
          selectedFilename: imagePath == null ? null : kIsWeb
              ? 'image.$imageSubtype'
              : imagePath.split(Platform.pathSeparator).last,
          expectedSession: session);
      _requireSession(session, isCurrent);
      if (intent['state'] != 'preparing' && imagePath != null && !kIsWeb) {
        final exists = await File(imagePath).exists();
        _requireSession(session, isCurrent);
        if (!exists) {
          final result = await replayOnlineIntent(intent['id']);
          _requireSession(session, isCurrent);
          return CommunityPost.fromJson(result);
        }
      }
      final token = AuthService().token;
      final uri = Uri.parse('${ApiConfig.baseUrl}${ApiConfig.communityPosts}');
      final request = http.MultipartRequest('POST', uri);


      if (token.isNotEmpty) {
        request.headers['Authorization'] = 'Bearer $token';
      }

      if (acceptedRules) request.fields['acceptedRules'] = 'community-v1';
      request.fields['learningLanguage'] =
          TargetLanguage.code(learningLanguage);
      if (text != null && text.trim().isNotEmpty) {
        request.fields['text'] = text.trim();
      }

      if (imagePath != null &&
          imagePath.isNotEmpty) {
        if (kIsWeb) {
          final response = await http.getMedia(Uri.parse(imagePath));
          _requireSession(session, isCurrent);
          final multipartFile = http.MultipartFile.fromBytes(
            'image',
            response.bodyBytes,
            filename: 'image.$imageSubtype',
            contentType: MediaType('image', imageSubtype),
          );
          request.files.add(multipartFile);
        } else {
          final file = File(imagePath);
          final exists = await file.exists();
          _requireSession(session, isCurrent);
          if (exists) {
            final length = await file.length();
            _requireSession(session, isCurrent);
            if (length > 5 * 1024 * 1024) {
              throw StateError('Image exceeds the recovery storage limit. No post was sent.');
            }
            final multipartFile = await http.MultipartFile.fromPath(
              'image',
              imagePath,
              contentType: MediaType('image', imageSubtype),
            );
            _requireSession(session, isCurrent);
            request.files.add(multipartFile);
          } else {
            throw StateError(
                'The selected image is unavailable. Retry with the original image.');
          }
        }
      }

      final prepared = await _prepareUpload(request);
      _requireSession(session, isCurrent);
      await OnlineIntentService.finishCommunityPreparation(intent['id'], {
            'fields': Map<String, String>.from(prepared.request.fields),
            'files': prepared.files.map((file) => {
              'field': file.field, 'filename': file.filename,
              'contentType': file.contentType.toString(), 'bytes': base64Encode(file.bytes),
            }).toList(),
          }, expectedSession: session);
      _requireSession(session, isCurrent);
      final result = await replayOnlineIntent(intent['id']);
      _requireSession(session);
      final post = CommunityPost.fromJson(result);
      await _invalidate(session, postId: post.id, language: post.learningLanguage);
      _requireSession(session, isCurrent);
      return post;
    } catch (_) {
      rethrow;
    }
  }

  Future<CommunityPost> updatePost({
    bool acceptedRules = false,
    required String postId,
    required int expectedRevision,
    String? text,
    bool? removeImage,
    String? newImagePath,
    String? newImageName,
    SessionSnapshot? expectedSession,
    String? operationId,
    bool Function()? isCurrent,
  }) async {
    try {
      final session = expectedSession ?? AuthService().captureSession();
      _requireSession(session);
      final token = AuthService().token;
      final uri =
          Uri.parse('${ApiConfig.baseUrl}${ApiConfig.communityPosts}/$postId');
      final imageSubtype = _getFileExtension(newImageName ?? newImagePath ?? '');
      final slot = '${session.revision}:edit:$postId';
      final payload = jsonEncode(
        [postId, expectedRevision, text, removeImage, newImagePath, imageSubtype],
      );
      final id = _intents.operation(
          slot,
          payload,
          operationId: operationId);
      final uploadKey = '${session.revision}:community-update:$id';
      _bindUpload(uploadKey, payload);
      final request = http.MultipartRequest('PUT', uri);
      request.headers['X-Idempotency-Key'] = id;
      if (acceptedRules) request.fields['acceptedRules'] = 'community-v1';
      request.fields['expectedRevision'] = '$expectedRevision';

      if (token.isNotEmpty) {
        request.headers['Authorization'] = 'Bearer $token';
      }

      if (text != null) {
        request.fields['text'] = text.trim();
      }
      if (removeImage != null) {
        request.fields['removeImage'] = removeImage ? 'true' : 'false';
      }

      if (!_uploads.containsKey(uploadKey) &&
          newImagePath != null &&
          newImagePath.isNotEmpty) {
        if (kIsWeb) {
          final response = await http.getMedia(Uri.parse(newImagePath));
          final multipartFile = http.MultipartFile.fromBytes(
            'image',
            response.bodyBytes,
            filename: 'image.$imageSubtype',
            contentType: MediaType('image', imageSubtype),
          );
          request.files.add(multipartFile);
        } else {
          final file = File(newImagePath);
          if (await file.exists()) {
            final multipartFile = await http.MultipartFile.fromPath(
              'image',
              newImagePath,
              contentType: MediaType('image', imageSubtype),
            );
            request.files.add(multipartFile);
          } else {
            throw StateError(
                'The selected image is unavailable. Retry with the original image.');
          }
        }
      }

      final prepared = await _uploads.putIfAbsent(
          uploadKey, () => PreparedMultipartMutation.prepare(request));
      final response = await prepared.send(session);

      if (response.statusCode == 200 || response.statusCode == 201) {
        _requireSession(session);
        final decoded = json.decode(response.body);
        final post = CommunityPost.fromJson(decoded);
        if (post.id.isEmpty) {
          throw const FormatException('Missing post acknowledgement identity');
        }
        _uploads.remove(uploadKey);
        _uploadPayloads.remove(uploadKey);
        _intents.complete(slot, id);
        _requireSession(session, isCurrent);
        await _invalidate(session,
            postId: post.id,
            language: post.learningLanguage,
            isCurrent: isCurrent);
        _requireSession(session);
        return post;
      } else {
        throw Exception(response.body);
      }
    } catch (e) {
      rethrow;
    }
  }

  Future<void> deletePost(
      {required String postId,
      required int expectedRevision,
      String? learningLanguage,
      SessionSnapshot? expectedSession,
      String? operationId,
      bool Function()? isCurrent}) async {
    try {
      final session = expectedSession ?? AuthService().captureSession();
      _requireSession(session);
      final token = AuthService().token;
      final slot = '${session.revision}:delete:$postId';
      final id = _intents.operation(slot, '$expectedRevision',
          operationId: operationId);
      final headers = <String, String>{
        'X-Idempotency-Key': id,
        'X-Resource-Revision': '$expectedRevision'
      };
      if (token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }

      final url = '${ApiConfig.baseUrl}${ApiConfig.communityPosts}/$postId';
      late http.Response response;
      try {
        response = await mutationRequest(() {
          _requireSession(session);
          return http.delete(Uri.parse(url), headers: headers);
        }, session);
      } on ApiException catch (error) {
        if (error.statusCode != 404) rethrow;
        // A resource-specific not-found response confirms absence. No revision
        // is ever advanced or guessed in order to force a deletion.
        _requireSession(session, isCurrent);
        _intents.complete(slot, id);
        await _invalidate(session, postId: postId, language: learningLanguage, isCurrent: isCurrent);
        return;
      }

      _intents.complete(slot, id);
      if (response.statusCode != 200 && response.statusCode != 204) {
        throw Exception('Failed to delete post: ${response.body}');
      }
      _requireSession(session);
      _requireSession(session, isCurrent);
      await _invalidate(session,
          postId: postId, language: learningLanguage, isCurrent: isCurrent);
      _requireSession(session);
    } catch (e) {
      rethrow;
    }
  }

  Future<Map<String, dynamic>> toggleLike(
      {required String postId,
      required bool liked,
      SessionSnapshot? expectedSession,
      String? operationId,
      bool Function()? isCurrent}) async {
    try {
      final session = expectedSession ?? AuthService().captureSession();
      _requireSession(session);
      final token = AuthService().token;
      final headers = <String, String>{
        'X-Idempotency-Key': operationId ?? newMutationId(),
        'Content-Type': 'application/json'
      };
      if (token.isNotEmpty) {
        headers['Authorization'] = 'Bearer $token';
      }

      final url =
          '${ApiConfig.baseUrl}${ApiConfig.communityPosts}/$postId/like';
      final response = await mutationRequest(() {
        _requireSession(session);
        return http.post(Uri.parse(url),
            headers: headers, body: jsonEncode({'liked': liked}));
      }, session, serialKey: '${session.ownerNamespace}:reaction:$postId');

      if (response.statusCode == 200 || response.statusCode == 201) {
        _requireSession(session);
        final decoded = json.decode(response.body);
        _requireSession(session, isCurrent);
        await _invalidate(session, postId: postId, isCurrent: isCurrent);
        _requireSession(session);
        return {
          'likesCount': decoded['likesCount'] ?? 0,
          'likedByMe': decoded['likedByMe'] ?? false,
        };
      } else {
        throw Exception('Failed to toggle like: ${response.body}');
      }
    } catch (e) {
      rethrow;
    }
  }

  String _getFileExtension(String path) {
    final extension = path.split('.').last.toLowerCase();
    if (extension == 'jpg' || extension == 'jpeg') return 'jpeg';
    if (extension == 'png') return 'png';
    if (extension == 'webp') return 'webp';
    return 'jpeg'; // Default
  }
}
