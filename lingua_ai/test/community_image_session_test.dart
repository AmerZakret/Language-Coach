import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lingua_ai/screens/community/community_post_tile.dart';
import 'package:lingua_ai/services/auth_service.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  const a = '507f1f77bcf86cd799439011', b = '507f1f77bcf86cd799439012';
  const reference = '/uploads/community/fixture.png';
  final pixel = base64Decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  );
  final auth = AuthService();

  void signIn(String id) => auth.setBackendSession(
    id: id,
    name: id,
    email: '$id@example.test',
    token: id,
  );

  Widget page() => MaterialApp(
    home: Scaffold(
      body: ListenableBuilder(
        listenable: auth,
        builder: (_, _) {
          final session = auth.captureSession();
          return CommunityPostImage(
            key: ValueKey(session.revision),
            reference: reference,
            session: session,
          );
        },
      ),
    ),
  );

  testWidgets('feed image opens in the viewer and never outlives its account', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    await auth.init();
    signIn(a);
    final bearers = <String?>[];
    await http.runWithClient(
      () async {
        await tester.pumpWidget(page());
        await tester.pumpAndSettle();
        expect(find.byType(Image), findsOneWidget);

        // Decoding needs real async work before the image has a tappable size.
        final image = tester.widget<Image>(find.byType(Image)).image;
        await tester.runAsync(
          () => precacheImage(image, tester.element(find.byType(Image))),
        );
        await tester.pumpAndSettle();

        await tester.tap(find.byType(Image));
        await tester.pumpAndSettle();
        expect(find.text('Attached post image'), findsOneWidget);
        expect(find.byType(InteractiveViewer), findsOneWidget);

        // The second account is refused, so any visible image would be stale.
        signIn(b);
        await tester.pumpAndSettle();
        expect(find.byType(InteractiveViewer), findsNothing);
        expect(find.byType(Image), findsNothing);
        expect(find.text('Image unavailable · Retry'), findsOneWidget);
      },
      () => MockClient((request) async {
        if (!request.url.path.endsWith(reference)) return http.Response('', 503);
        final bearer = request.headers['Authorization'];
        bearers.add(bearer);
        return bearer == 'Bearer $a'
            ? http.Response.bytes(
                pixel,
                200,
                headers: {'content-type': 'image/png'},
              )
            : http.Response('', 404);
      }),
    );
    expect(bearers, ['Bearer $a', 'Bearer $b']);
  });

  testWidgets('an image held by an old session is hidden', (tester) async {
    SharedPreferences.setMockInitialValues({});
    await auth.init();
    signIn(a);
    final old = auth.captureSession();
    await http.runWithClient(
      () async {
        Widget held() => MaterialApp(
          home: Scaffold(
            // A fresh wrapper forces a rebuild with the same stale session.
            body: Builder(
              builder: (_) =>
                  CommunityPostImage(reference: reference, session: old),
            ),
          ),
        );
        await tester.pumpWidget(held());
        await tester.pumpAndSettle();
        expect(find.byType(Image), findsOneWidget);
        signIn(b);
        await tester.pumpWidget(held());
        await tester.pump();
        expect(find.byType(Image), findsNothing);
      },
      () => MockClient(
        (_) async => http.Response.bytes(
          pixel,
          200,
          headers: {'content-type': 'image/png'},
        ),
      ),
    );
  });
}
