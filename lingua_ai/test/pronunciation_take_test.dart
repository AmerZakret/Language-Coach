import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/services/pronunciation_take.dart';

void main() {
  test('discard removes only its own recording and is safe to repeat', () async {
    final root = await Directory.systemTemp.createTemp('lugani-audio-test-');
    final first = await PronunciationTake.create(temporaryRoot: root);
    final second = await PronunciationTake.create(temporaryRoot: root);
    final firstFile = File(first.path);
    final secondFile = File(second.path);
    final sibling = File('${firstFile.parent.path}${Platform.pathSeparator}protected.txt');
    try {
      await firstFile.writeAsString('synthetic take one');
      await secondFile.writeAsString('synthetic take two');
      await sibling.writeAsString('another fixture');
      await first.discard();
      await first.discard();
      expect(await firstFile.exists(), isFalse);
      expect(await secondFile.exists(), isTrue);
      expect(await sibling.exists(), isTrue);
      await second.discard();
      expect(await secondFile.parent.exists(), isFalse);
    } finally {
      if (await sibling.exists()) await sibling.delete();
      await first.discard();
      await second.discard();
      await root.delete();
    }
  });
}
