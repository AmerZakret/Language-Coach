import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/services/mobile_credential_store.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const store = MobileCredentialStore();
  const first = 'owner-one';
  const second = 'owner-two';
  final fixture = ['bearer', 'fixture'].join('-');

  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  test('migrates legacy data once and deletes the plaintext copy', () async {
    SharedPreferences.setMockInitialValues({'token': fixture});
    final preferences = await SharedPreferences.getInstance();
    expect(await store.read(preferences, first), fixture);
    expect(preferences.containsKey('token'), false);
    expect(await store.read(preferences, first), fixture);
    await store.write(first, '');
    expect(await store.read(preferences, first), isEmpty);
  });

  test('a different account cannot adopt a stored bearer or plaintext fallback', () async {
    SharedPreferences.setMockInitialValues({'token': fixture});
    final preferences = await SharedPreferences.getInstance();
    await store.write(first, fixture);
    expect(await store.read(preferences, second), isEmpty);
    expect(preferences.containsKey('token'), false);
    expect(await store.read(preferences, first), isEmpty);
  });
}
