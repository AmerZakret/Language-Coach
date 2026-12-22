import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lingua_ai/core/config/api_config.dart';
import 'package:lingua_ai/services/community_image_access.dart';

void main() {
  test('community images authenticate only the configured API image route', () {
    const bearer = 'synthetic-session';
    final url = '${ApiConfig.baseUrl}/uploads/community/fixture.png';
    expect(communityImageHeaders(url, bearer), {
      'Authorization': 'Bearer $bearer',
    });
    expect(communityImageHeaders(url, ''), isEmpty);
    for (final target in [
      'https://foreign.example/uploads/community/fixture.png',
      '${ApiConfig.baseUrl}/auth/login',
      '$url?token=never',
      '${ApiConfig.baseUrl}/uploads/community/../secret',
      '${ApiConfig.baseUrl}/uploads/community/a/b.png',
    ]) {
      expect(communityImageHeaders(target, bearer), isEmpty);
    }
  });

  test('image transport sends the bearer in headers and refuses redirects', () async {
    final url = '${ApiConfig.baseUrl}/uploads/community/fixture.png';
    final client = MockClient((request) async {
      expect(request.url.toString(), url);
      expect(request.followRedirects, isFalse);
      expect(request.headers['Authorization'], 'Bearer synthetic-session');
      expect(request.headers['Cache-Control'], 'no-store');
      return http.Response('', 302, headers: {'location': 'https://example.test'});
    });
    addTearDown(client.close);
    await expectLater(fetchCommunityImage(client, url, 'synthetic-session'),
        throwsFormatException);
  });

  test('image transport sends only headers the API preflight permits', () async {
    // Browsers drop the request when any of these is missing from the backend
    // CORS allowlist, so a new header here needs a matching backend change.
    final url = '${ApiConfig.baseUrl}/uploads/community/fixture.png';
    late Set<String> names;
    final client = MockClient((request) async {
      names = request.headers.keys.map((name) => name.toLowerCase()).toSet();
      return http.Response.bytes([1], 200, headers: {'content-type': 'image/png'});
    });
    addTearDown(client.close);
    await fetchCommunityImage(client, url, 'synthetic-session');
    expect(names, {'authorization', 'cache-control'});
  });

  test('a rejected image request never yields bytes', () async {
    final url = '${ApiConfig.baseUrl}/uploads/community/fixture.png';
    for (final status in [401, 403, 404]) {
      final client = MockClient((_) async => http.Response.bytes(
          [1, 2, 3], status, headers: {'content-type': 'image/png'}));
      addTearDown(client.close);
      await expectLater(fetchCommunityImage(client, url, 'synthetic-session'),
          throwsFormatException);
    }
  });

  test('image transport accepts authenticated raster responses', () async {
    final url = '${ApiConfig.baseUrl}/uploads/community/fixture.png';
    final client = MockClient((_) async => http.Response.bytes(
        [1, 2, 3], 200, headers: {'content-type': 'image/png'}));
    addTearDown(client.close);
    expect(await fetchCommunityImage(client, url, 'synthetic-session'), [1, 2, 3]);
  });
}
