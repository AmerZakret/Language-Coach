import type { TargetLanguageCode } from './language';
export type LessonLanguageCode = TargetLanguageCode;

export interface Question {
  id: string;
  question: string;
  options: string[];
  correctAnswer: string;
  type:
    | 'translation_tr_to_target'
    | 'translation_target_to_tr'
    | 'multiple_choice'
    | 'fill_blank'
    | 'grammar_correction'
    | 'meaning_match'
    | 'vocabulary_match';
}

export interface Lesson {
  id: string;
  targetLanguage: LessonLanguageCode;
  title: string;
  description: string;
  category: string;
  difficulty: string;
  level?: string;
  order?: number;
  duration: number | string;
  xpReward: number;
  questionCount?: number;
  questions?: Question[];
  curriculum?: {
    courseId: string;
    unitId: string;
    order: number;
    checkpoint: "unavailable";
    skipTest: "unavailable";
  };
}
