import 'package:flutter_test/flutter_test.dart';
import 'package:lingua_ai/models/lesson.dart';
import 'package:lingua_ai/services/lesson_checkpoint.dart';
import 'package:lingua_ai/services/progress_epoch.dart';
import 'package:shared_preferences/shared_preferences.dart';

Lesson fixture({String answer = 'Hello', String language = 'en'}) => Lesson(
  id: 'fixture-lesson',
  targetLanguage: language,
  title: 'A greeting',
  description: '',
  category: 'Conversation',
  difficulty: 'Beginner',
  duration: 5,
  xpReward: 10,
  questions: [
    Question(
      id: 'q1',
      question: 'Choose a greeting',
      options: ['Hello', 'Goodbye'],
      correctAnswer: answer,
      type: 'multiple_choice',
    ),
  ],
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test(
    'checkpoint survives a new store and is isolated by owner, language, epoch and question set',
    () async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      const owner = 'registered_fixture_a';
      final lesson = fixture();
      await LessonCheckpointStore(prefs, owner).save(
        lesson,
        const LessonCheckpoint(selected: 0, submitted: true, score: 1),
      );

      final restored = LessonCheckpointStore(prefs, owner);
      expect(restored.restore(lesson)?.submitted, true);
      expect(restored.restore(lesson)?.score, 1);
      expect(restored.updatedAt(lesson), greaterThan(0));
      expect(
        LessonCheckpointStore(prefs, 'registered_fixture_b').restore(lesson),
        isNull,
      );
      expect(restored.restore(fixture(answer: 'Goodbye')), isNull);
      expect(restored.restore(fixture(language: 'fr')), isNull);
      await prefs.setInt(ProgressEpoch.key(owner), 1);
      expect(restored.restore(lesson), isNull);
      await prefs.remove(ProgressEpoch.key(owner));
      await restored.save(lesson, null);
      expect(restored.updatedAt(lesson), 0);
    },
  );
}
