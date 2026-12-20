import type { Connection } from 'mongoose';
import { courseModel } from '../src/learning/learning.schema';
import type { Course, Unit } from '../src/learning/learning-content';

export async function seedLearningFixture(connection: Connection, size = 10) {
  const exams = (id: string) => ({
    id,
    revision: 1,
    exercises: Array.from({ length: size }, (_, index) => ({
      id: 'ex-' + (index + 1),
      revision: 1,
      kind: 'single_choice',
      prompt:
        index % 2 === 0
          ? 'Which greeting would you use in the morning?'
          : 'Which expression would you use when leaving?',
      choices:
        index % 2 === 0
          ? ['Good morning!', 'Good night!', 'See you later!']
          : ['See you later!', 'Good morning!', 'Nice to meet you!'],
      correctChoice: 0,
      objective: 'Everyday greetings',
    })),
  });
  const course: Course = {
    _id: 'conversation-foundations',
    language: 'en',
    level: 'Beginner',
    title: { en: 'Conversation foundations', tr: 'Konuşmanın temelleri' },
    revision: 1,
    state: 'published',
    access: 'open',
    units: [
      {
        id: 'first-conversations',
        revision: 1,
        title: { en: 'First conversations' },
        description: { en: 'Greet someone and end a short conversation.' },
        illustration: 'greetings',
        prerequisites: [],
        lessons: [
          { lessonId: 'morning-greetings', required: true, prerequisites: [] },
          { lessonId: 'extra-greetings', required: false, prerequisites: [] },
        ],
        checkpoint: exams('first-checkpoint') as Unit['checkpoint'],
        skip: exams('first-skip') as Unit['skip'],
      },
      {
        id: 'friendly-goodbyes',
        revision: 1,
        title: { en: 'Friendly goodbyes' },
        description: { en: 'Choose a friendly way to say goodbye.' },
        illustration: 'map',
        prerequisites: ['first-conversations'],
        lessons: [
          { lessonId: 'goodbye-practice', required: true, prerequisites: [] },
        ],
        checkpoint: exams('goodbye-checkpoint') as Unit['checkpoint'],
        skip: exams('goodbye-skip') as Unit['skip'],
      },
    ],
  };
  await connection.model(courseModel).create(course);
  await connection.model('Lesson').create(
    course.units.flatMap((unit, i) =>
      unit.lessons.map((entry, j) => ({
        id: entry.lessonId,
        targetLanguage: 'en',
        title: ['Morning greetings', 'Extra practice', 'Goodbye practice'][
          i * 2 + j
        ],
        description: 'Choose a suitable greeting or goodbye.',
        category: 'Conversation',
        difficulty: 'Beginner',
        level: 'Beginner',
        order: i * 2 + j,
        duration: 4,
        xpReward: 10,
        delivery: 'managed',
        learningCourseId: course._id,
        learningUnitId: unit.id,
        contentRevision: 1,
        questions: exams('lesson').exercises.map((q) => ({
          id: q.id,
          question: q.prompt,
          options: q.choices,
          correctAnswer: q.choices[0],
          type: 'multiple_choice',
        })),
      })),
    ),
  );
  return course;
}
