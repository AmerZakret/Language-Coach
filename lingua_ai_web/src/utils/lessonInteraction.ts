import type { Question } from "../types/lesson";
import type { LessonCheckpoint } from "./lessonCheckpoint";

export function freshLessonAttempt(): LessonCheckpoint {
  return { index: 0, selected: null, submitted: false, score: 0 };
}

export function exerciseInstruction(type: Question["type"]) {
  switch (type) {
    case "fill_blank": return "lesson_instruction_blank";
    case "translation_tr_to_target":
    case "translation_target_to_tr": return "lesson_instruction_translation";
    case "grammar_correction": return "lesson_instruction_grammar";
    case "meaning_match":
    case "vocabulary_match": return "lesson_instruction_meaning";
    default: return "lesson_instruction_choice";
  }
}

export function answerIsCorrect(question: Question, selected: number | null) {
  return selected !== null && question.options[selected] === question.correctAnswer;
}

type LessonIntent = { type: "select"; option: number } | { type: "check" } | { type: "continue" };

export function changeLessonAnswer(state: LessonCheckpoint, intent: LessonIntent, question: Question) {
  switch (intent.type) {
    case "select":
      if (state.submitted || state.selected === intent.option ||
          !Number.isInteger(intent.option) || !(intent.option in question.options)) return state;
      return { ...state, selected: intent.option };
    case "check":
      if (state.submitted || state.selected === null) return state;
      return { ...state, submitted: true, score: state.score + Number(answerIsCorrect(question, state.selected)) };
    case "continue":
      return state.submitted ? { ...freshLessonAttempt(), index: state.index + 1, score: state.score } : state;
  }
}
