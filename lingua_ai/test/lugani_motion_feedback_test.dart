import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/core/theme/lugani_motion.dart';
import 'package:lingua_ai/services/sound_service.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'native haptic dispatch deduplicates and respects media and preferences',
    () async {
      final calls = <MethodCall>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
            if (call.method == 'HapticFeedback.vibrate') calls.add(call);
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, null),
      );
      SharedPreferences.setMockInitialValues({
        'sound_enabled': false,
        'lugani_haptics': true,
      });
      final feedback = SoundService();
      await feedback.init();
      await feedback.feedback(LuganiFeedback.select);
      await feedback.feedback(LuganiFeedback.select);
      expect(calls.length, 1);
      final mic = Object();
      final speech = Object();
      await feedback.beginMedia(mic);
      await feedback.beginMedia(speech);
      feedback.endMedia(mic);
      await feedback.feedback(LuganiFeedback.correct);
      expect(calls.length, 1);
      feedback.endMedia(speech);
      await feedback.feedback(LuganiFeedback.correct);
      expect(calls.length, 2);
      await feedback.toggleHaptics();
      await feedback.feedback(LuganiFeedback.notification);
      expect(calls.length, 2);
      await feedback.init();
      expect(feedback.hapticsEnabled, false);
      expect(feedback.isSoundEnabled, false);
    },
  );

  testWidgets('native entrance animates only when motion is permitted', (
    tester,
  ) async {
    Widget entrance(bool reduced) => MaterialApp(
      home: MediaQuery(
        data: MediaQueryData(disableAnimations: reduced),
        child: const LuganiEntrance(child: Text('Lesson feedback')),
      ),
    );
    await tester.pumpWidget(entrance(false));
    final entranceOpacity = find.descendant(
      of: find.byType(LuganiEntrance),
      matching: find.byType(Opacity),
    );
    expect(tester.widget<Opacity>(entranceOpacity).opacity, lessThan(1));
    await tester.pump(LuganiMotion.component);
    expect(tester.widget<Opacity>(entranceOpacity).opacity, 1);
    await tester.pumpWidget(entrance(true));
      expect(tester.widget<Opacity>(entranceOpacity).opacity, 1);
    expect(find.text('Lesson feedback'), findsOneWidget);
  });
}
