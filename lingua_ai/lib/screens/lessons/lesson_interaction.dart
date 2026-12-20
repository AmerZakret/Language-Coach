import '../../models/lesson.dart';
import '../../services/lesson_checkpoint.dart';

String lessonInstruction(String type) => switch (type) {
  'fill_blank' => 'lesson_instruction_blank',
  'translation_tr_to_target' ||
  'translation_target_to_tr' => 'lesson_instruction_translation',
  'grammar_correction' => 'lesson_instruction_grammar',
  'meaning_match' || 'vocabulary_match' => 'lesson_instruction_meaning',
  _ => 'lesson_instruction_choice',
};

bool lessonAnswerIsCorrect(Question question, int? selected) =>
    selected != null && question.options[selected] == question.correctAnswer;

LessonCheckpoint selectLessonOption(
  LessonCheckpoint state,
  Question question,
  int option,
) {
  if (state.submitted ||
      state.selected == option ||
      option < 0 ||
      option >= question.options.length) {
    return state;
  }
  return LessonCheckpoint(
    index: state.index,
    selected: option,
    score: state.score,
  );
}

LessonCheckpoint checkLessonAnswer(LessonCheckpoint state, Question question) {
  if (state.submitted || state.selected == null) return state;
  return LessonCheckpoint(
    index: state.index,
    selected: state.selected,
    submitted: true,
    score:
        state.score + (lessonAnswerIsCorrect(question, state.selected) ? 1 : 0),
  );
}
