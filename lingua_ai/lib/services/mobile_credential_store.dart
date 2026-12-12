import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

class MobileCredentialStore {
  const MobileCredentialStore([this.storage = const FlutterSecureStorage()]);
  final FlutterSecureStorage storage;
  static const _key = 'lugani.session.v1';

  Future<String> read(SharedPreferences prefs, String owner) async {
    final legacy = prefs.getString('token');
    // If retrieval fails, the legacy plaintext must still be removed.
    try {
      final encoded = await storage.read(key: _key);
      if (encoded != null) {
        final record = jsonDecode(encoded);
        if (record is Map && record['owner'] == owner &&
            record['bearer'] is String && owner.isNotEmpty) {
          return record['bearer'] as String;
        }
        await storage.delete(key: _key);
        return '';
      }
      if (owner.isEmpty || legacy == null || legacy.isEmpty) return '';
      await write(owner, legacy);
      return legacy;
    } finally {
      if (legacy != null && !await prefs.remove('token')) {
        throw StateError('Failed to remove legacy credential');
      }
    }
  }

  Future<void> write(String owner, String bearer) =>
      bearer.isEmpty ? storage.delete(key: _key) :
      storage.write(key: _key, value: jsonEncode({'owner': owner, 'bearer': bearer}));
}
