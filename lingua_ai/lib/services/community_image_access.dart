import 'dart:typed_data';

import '../core/config/api_config.dart';
import 'backend_http.dart' as http;

/// Never attach an account bearer to a foreign origin or unrelated endpoint.
Map<String, String> communityImageHeaders(String reference, String token) {
  final uri = Uri.tryParse(reference);
  final base = Uri.parse(ApiConfig.baseUrl);
  if (token.isEmpty ||
      uri == null ||
      uri.userInfo.isNotEmpty ||
      !uri.hasAuthority ||
      uri.scheme != base.scheme ||
      uri.origin != base.origin ||
      uri.hasQuery ||
      uri.hasFragment ||
      !RegExp(r'^/uploads/community/[a-zA-Z0-9.-]+$').hasMatch(uri.path)) {
    return const {};
  }
  return {'Authorization': 'Bearer $token'};
}

Future<Uint8List> fetchCommunityImage(
    http.Client client, String reference, String token) async {
  final headers = communityImageHeaders(reference, token);
  if (headers.isEmpty) throw const FormatException('Invalid community image');
  final request = http.Request('GET', Uri.parse(reference))
    ..followRedirects = false
    ..headers.addAll({...headers, 'Cache-Control': 'no-store'});
  final response = await client.send(request);
  const maximumBytes = 5 * 1024 * 1024;
  final mime = response.headers['content-type']?.split(';').first;
  if (response.statusCode != 200 ||
      !const ['image/jpeg', 'image/png', 'image/webp'].contains(mime) ||
      (response.contentLength ?? 0) > maximumBytes) {
    throw const FormatException('Invalid community image response');
  }
  final bytes = BytesBuilder(copy: false);
  await for (final chunk in response.stream) {
    if (bytes.length + chunk.length > maximumBytes) {
      throw const FormatException('Community image exceeds size limit');
    }
    bytes.add(chunk);
  }
  if (bytes.isEmpty) throw const FormatException('Empty community image');
  return bytes.takeBytes();
}
