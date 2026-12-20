import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { targetLanguageCode } from '../common/target-language';
import { Lesson } from '../lessons/schemas/lesson.schema';
import { MutationTimeline } from '../operations/mutation-timeline';
import { initializeDevelopmentIndexes } from '../operations/schema-startup';
import { readTimelineControl } from '../operations/timeline-gate';
import { ProgressService } from '../progress/progress.service';
import { Progress } from '../progress/schemas/progress.schema';
import { User } from '../users/schemas/user.schema';
import {
  assessmentPass,
  contentStamp,
  exerciseView,
  grade,
  learningId,
  lessonExercises,
  lessonPass,
  unsupportedContent,
  validateCourse,
  type AnswerV1,
  type AttemptKind,
  type ChoiceV1,
  type Course,
  type Localized,
  type Unit,
} from './learning-content';
import { attemptModel, courseModel, type Attempt } from './learning.schema';

type Start = {
  unitId: string;
  kind: AttemptKind;
  lessonId?: string;
  retryOf?: string;
};
type Activity = {
  kind: AttemptKind;
  id: string;
  revision: number;
  exercises: ChoiceV1[];
  lesson?: Lesson;
};
type Content = { course: Course; lessons: Map<string, Lesson> };
type ActiveProgress = {
  timeline: string;
  stamp: string;
  answered: number;
  total: number;
};

function localizedView({ en, tr, ar }: Localized): Localized {
  return {
    en,
    ...(tr === undefined ? {} : { tr }),
    ...(ar === undefined ? {} : { ar }),
  };
}

function unavailable() {
  return new ConflictException({
    code: 'LEARNING_LOCKED',
    message: 'Complete the activity requirements first.',
  });
}
const objectId = (value: string) => {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/u.test(value))
    throw new NotFoundException('Learning record not found');
  return new Types.ObjectId(value);
};

@Injectable()
export class LearningService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(courseModel) private readonly courses: Model<Course>,
    @InjectModel(attemptModel) private readonly attempts: Model<Attempt>,
    @InjectModel(Lesson.name) private readonly lessons: Model<Lesson>,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Progress.name) private readonly progress: Model<Progress>,
    private readonly timeline: MutationTimeline,
    private readonly progressService: ProgressService,
  ) {}

  async onModuleInit() {
    await initializeDevelopmentIndexes(this.courses);
    await initializeDevelopmentIndexes(this.attempts);
  }

  private async readUser(userId: string, session: ClientSession) {
    const user = await this.users.findById(objectId(userId)).session(session);
    if (!user) throw new NotFoundException('Learning account not found');
    return user;
  }

  private mutate<T>(
    userId: string,
    operation: (
      user: User,
      session: ClientSession,
      timeline: string,
    ) => Promise<T>,
  ) {
    return this.timeline.transaction('progress', async (session, admission) => {
      // Contend with reset, account deletion and other devices on the existing owner fence.
      const user = await this.users.findOneAndUpdate(
        { _id: objectId(userId) },
        { $inc: { progressWriteRevision: 1 } },
        { session, returnDocument: 'after' },
      );
      if (!user) throw new NotFoundException('Learning account not found');
      return operation(user, session, admission.dataTimelineId);
    });
  }

  private async content(
    courseId: string,
    session: ClientSession,
  ): Promise<Content> {
    if (typeof courseId !== 'string' || !learningId.test(courseId))
      throw new NotFoundException('Course not found');
    const course = await this.courses
      .findOne({ _id: courseId, state: 'published' })
      .session(session)
      .lean();
    if (!course) throw new NotFoundException('Course not found');
    const ids = validateCourse(course);
    const rows = await this.lessons
      .find({ id: { $in: ids }, delivery: 'managed' })
      .session(session)
      .lean();
    const lessons = new Map(rows.map((lesson) => [lesson.id, lesson]));
    for (const unit of course.units) {
      for (const entry of unit.lessons) {
        const lesson = lessons.get(entry.lessonId);
        if (
          !lesson ||
          lesson.learningCourseId !== course._id ||
          lesson.learningUnitId !== unit.id ||
          lesson.targetLanguage !== course.language ||
          lesson.level !== course.level ||
          !Number.isSafeInteger(lesson.xpReward) ||
          lesson.xpReward < 0
        )
          unsupportedContent();
      }
    }
    return { course, lessons };
  }

  private enrolled(user: User, course: Course) {
    return user.learningEnrollments?.includes(course._id) === true;
  }

  catalog(userId: string, language: string) {
    const code = targetLanguageCode(language);
    return this.connection.transaction(async (session) => {
      const user = await this.readUser(userId, session);
      const rows = await this.courses
        .find({ language: code, state: 'published' })
        .select({ _id: 1 })
        .sort({ _id: 1 })
        .session(session)
        .lean();
      const catalog: Awaited<ReturnType<LearningService['catalogCourse']>>[] =
        [];
      const timeline = rows.length
        ? await readTimelineControl(this.connection, 5000, session).then(
            (control) => control.dataTimelineId,
            () => null,
          )
        : null;
      for (const row of rows) {
        const content = await this.content(row._id, session);
        catalog.push(
          await this.catalogCourse(user, content, session, timeline),
        );
      }
      return catalog;
    });
  }

  private scope(user: User, courseId: string) {
    return {
      userId: new Types.ObjectId(user._id.toString()),
      epoch: user.progressEpoch ?? 0,
      courseId,
    };
  }

  private async state(user: User, content: Content, session: ClientSession) {
    const completed = await this.progress
      .find({
        userId: user._id.toString(),
        lessonId: { $in: [...content.lessons.keys()] },
        status: { $in: ['completed', null] },
      })
      .select({ lessonId: 1, score: 1 })
      .session(session)
      .lean();
    const grades = await this.attempts
      .aggregate<{
        _id: { unitId: string; kind: AttemptKind; activityId: string };
        best: number | null;
        passed: boolean;
        active: ActiveProgress | null;
      }>([
        { $match: this.scope(user, content.course._id) },
        { $sort: { _id: -1 } },
        {
          $group: {
            _id: {
              unitId: '$unitId',
              kind: '$kind',
              activityId: '$activityId',
            },
            best: { $max: '$result.basisPoints' },
            passed: { $max: { $eq: ['$result.passed', true] } },
            active: {
              $first: {
                $cond: [
                  { $eq: [{ $type: '$result' }, 'missing'] },
                  {
                    timeline: '$dataTimelineId',
                    stamp: '$contentStamp',
                    answered: { $size: '$answers' },
                    total: '$total',
                  },
                  null,
                ],
              },
            },
          },
        },
      ])
      .session(session);
    const passedUnits = new Map<string, 'checkpoint' | 'skip'>();
    for (const grade of grades) {
      if (
        grade.passed &&
        grade._id.kind !== 'lesson' &&
        (grade._id.kind === 'checkpoint' || !passedUnits.has(grade._id.unitId))
      ) {
        passedUnits.set(grade._id.unitId, grade._id.kind);
      }
    }
    return {
      completed: new Map(completed.map((row) => [row.lessonId, row.score])),
      grades: new Map(
        grades.map((row) => [
          this.gradeKey(row._id.unitId, row._id.kind, row._id.activityId),
          row,
        ]),
      ),
      passedUnits,
    };
  }

  private gradeKey(unit: string, kind: AttemptKind, id: string) {
    return [unit, kind, id].join(':');
  }

  private async catalogCourse(
    user: User,
    content: Content,
    session: ClientSession,
    timeline: string | null,
  ) {
    const { course, lessons } = content;
    const state = await this.state(user, content, session);
    const enrolled = this.enrolled(user, course);
    const units = course.units.map((unit) => {
      const missingUnits = unit.prerequisites.filter(
        (id) => !state.passedUnits.has(id),
      );
      const available = enrolled && !missingUnits.length;
      const activeProgress = (
        kind: AttemptKind,
        id: string,
        revision: number,
        exercises: () => ChoiceV1[],
      ) => {
        const active = state.grades.get(
          this.gradeKey(unit.id, kind, id),
        )?.active;
        if (!available || !active || !timeline || active.timeline !== timeline)
          return null;
        try {
          if (
            active.stamp === contentStamp(course, unit, revision, exercises())
          )
            return { answered: active.answered, total: active.total };
        } catch (error) {
          if (!(error instanceof ConflictException)) throw error;
          // An unsupported exercise revision is no longer resumable.
        }
        return null;
      };
      const items = unit.lessons.map((entry) => {
        const lesson = lessons.get(entry.lessonId)!;
        const grade = state.grades.get(
          this.gradeKey(unit.id, 'lesson', lesson.id),
        );
        const missingLessons = entry.prerequisites.filter(
          (id) => !state.completed.has(id),
        );
        const passed = state.completed.has(lesson.id);
        const progress = missingLessons.length
          ? null
          : activeProgress('lesson', lesson.id, lesson.contentRevision!, () =>
              lessonExercises(lesson),
            );
        return {
          id: lesson.id,
          title: localizedView(entry.title ?? { en: lesson.title }),
          description: localizedView(
            entry.description ?? { en: lesson.description },
          ),
          required: entry.required,
          available: available && !missingLessons.length,
          passed,
          inProgress: progress !== null,
          progress,
          missingLessons,
          bestBasisPoints:
            grade?.best ??
            (passed ? state.completed.get(lesson.id)! * 100 : null),
        };
      });
      const missingRequired = items
        .filter((lesson) => lesson.required && !lesson.passed)
        .map((lesson) => lesson.id);
      const skip = unit.skip;
      return {
        id: unit.id,
        title: localizedView(unit.title),
        description: localizedView(unit.description),
        illustration: unit.illustration,
        available,
        passedVia: state.passedUnits.get(unit.id) ?? null,
        missingUnits,
        missingRequired,
        completedCount: items.filter((item) => item.passed).length,
        lessons: items,
        checkpoint: {
          available: available && !missingRequired.length,
          threshold: assessmentPass,
          progress: missingRequired.length
            ? null
            : activeProgress(
                'checkpoint',
                unit.checkpoint.id,
                unit.checkpoint.revision,
                () => unit.checkpoint.exercises,
              ),
        },
        skip: skip
          ? {
              available,
              threshold: assessmentPass,
              progress: activeProgress(
                'skip',
                skip.id,
                skip.revision,
                () => skip.exercises,
              ),
            }
          : null,
      };
    });
    const open = units.filter((unit) => unit.available);
    const next = open
      .flatMap((unit) =>
        unit.lessons
          .filter(
            (lesson) => lesson.required && lesson.available && !lesson.passed,
          )
          .map((lesson) => ({
            unitId: unit.id,
            lessonId: lesson.id,
            inProgress: lesson.inProgress,
          })),
      )
      .filter((lesson) => !state.passedUnits.has(lesson.unitId));
    return {
      id: course._id,
      title: localizedView(course.title),
      level: course.level,
      language: course.language,
      enrolled,
      canEnroll: course.access === 'open' && !enrolled,
      passed: enrolled && units.every((unit) => unit.passedVia !== null),
      units,
      next: next.find((lesson) => lesson.inProgress) ?? next[0] ?? null,
    };
  }

  enroll(userId: string, courseId: string) {
    return this.mutate(userId, async (user, session) => {
      const { course } = await this.content(courseId, session);
      if (!this.enrolled(user, course)) {
        if (course.access !== 'open')
          throw new ForbiddenException('Course enrollment is restricted');
        await this.users.updateOne(
          { _id: user._id },
          { $addToSet: { learningEnrollments: course._id } },
          { session },
        );
      }
      return { enrolled: true };
    });
  }

  private activity(
    content: Content,
    unitId: string,
    kind: AttemptKind,
    lessonId?: string,
  ) {
    const unit = content.course.units.find(
      (candidate) => candidate.id === unitId,
    );
    if (!unit) throw new NotFoundException('Unit not found');
    if (kind === 'lesson') {
      const entry = unit.lessons.find((item) => item.lessonId === lessonId);
      if (!entry) throw new NotFoundException('Lesson not found');
      const lesson = content.lessons.get(entry.lessonId)!;
      return {
        unit,
        item: {
          kind,
          id: lesson.id,
          revision: lesson.contentRevision!,
          exercises: lessonExercises(lesson),
          lesson,
        } satisfies Activity,
      };
    }
    if (lessonId !== undefined || (kind !== 'skip' && kind !== 'checkpoint'))
      throw new BadRequestException('Invalid activity');
    const assessment = unit[kind];
    if (!assessment) throw new NotFoundException('Assessment not found');
    return {
      unit,
      item: {
        kind,
        id: assessment.id,
        revision: assessment.revision,
        exercises: assessment.exercises,
      } satisfies Activity,
    };
  }

  private async authorize(
    user: User,
    content: Content,
    unit: Unit,
    item: Activity,
    session: ClientSession,
  ) {
    if (!this.enrolled(user, content.course))
      throw new ForbiddenException('Course enrollment is required');
    const state = await this.state(user, content, session);
    if (unit.prerequisites.some((id) => !state.passedUnits.has(id)))
      throw unavailable();
    const required =
      item.kind === 'checkpoint'
        ? unit.lessons
            .filter((lesson) => lesson.required)
            .map((lesson) => lesson.lessonId)
        : item.kind === 'lesson'
          ? unit.lessons.find((lesson) => lesson.lessonId === item.id)!
              .prerequisites
          : [];
    if (required.some((id) => !state.completed.has(id))) throw unavailable();
  }

  start(userId: string, courseId: string, request: Start) {
    return this.mutate(userId, async (user, session, timeline) => {
      const content = await this.content(courseId, session);
      const { item, unit } = this.activity(
        content,
        request.unitId,
        request.kind,
        request.lessonId,
      );
      await this.authorize(user, content, unit, item, session);
      const stamp = contentStamp(
        content.course,
        unit,
        item.revision,
        item.exercises,
      );
      const scope = {
        ...this.scope(user, courseId),
        dataTimelineId: timeline,
        unitId: unit.id,
        kind: item.kind,
        activityId: item.id,
      };
      const last = await this.attempts
        .findOne(scope)
        .sort({ _id: -1 })
        .session(session)
        .lean();
      if (request.retryOf !== undefined) {
        const source =
          last?._id.toString() === request.retryOf
            ? last
            : await this.attempts
                .findOne({ ...scope, _id: objectId(request.retryOf) })
                .session(session)
                .lean();
        if (!source?.result) throw unavailable();
      }
      if (
        last &&
        last.contentStamp === stamp &&
        (!last.result || request.retryOf !== last._id.toString())
      ) {
        return this.view(last, item);
      }
      const [attempt] = await this.attempts.create(
        [
          {
            ...scope,
            contentStamp: stamp,
            contentRevision: item.revision,
            total: item.exercises.length,
            answers: [],
          },
        ],
        { session },
      );
      return this.view(attempt, item);
    });
  }

  private async active(
    user: User,
    id: string,
    timeline: string,
    session: ClientSession,
  ) {
    const record = await this.attempts
      .findOne({
        _id: objectId(id),
        userId: user._id,
        epoch: user.progressEpoch ?? 0,
        dataTimelineId: timeline,
      })
      .session(session);
    if (!record) throw new NotFoundException('Attempt not found');
    const content = await this.content(record.courseId, session);
    const { item, unit } = this.activity(
      content,
      record.unitId,
      record.kind,
      record.kind === 'lesson' ? record.activityId : undefined,
    );
    if (
      record.activityId !== item.id ||
      record.contentStamp !==
        contentStamp(content.course, unit, item.revision, item.exercises)
    ) {
      throw new ConflictException({
        code: 'LEARNING_REVISION_CHANGED',
        message: 'Lesson content changed. Start a new attempt from Lessons.',
      });
    }
    await this.authorize(user, content, unit, item, session);
    return { record, item };
  }

  answer(userId: string, id: string, exerciseId: string, answer: AnswerV1) {
    return this.mutate(userId, async (user, session, timeline) => {
      const { record, item } = await this.active(user, id, timeline, session);
      const previous = record.answers.find(
        (row) => row.exerciseId === exerciseId,
      );
      if (previous) {
        if (previous.choice !== answer.choice)
          throw new ConflictException('This answer is already checked');
        return this.view(record, item);
      }
      const exercise = item.exercises[record.answers.length];
      if (
        record.result ||
        exercise?.id !== exerciseId ||
        answer.choice >= exercise.choices.length
      ) {
        throw new ConflictException('Exercise is no longer current');
      }
      record.answers.push({
        exerciseId,
        choice: answer.choice,
        correct: exercise.correctChoice === answer.choice,
        objective: exercise.objective,
      });
      await record.save({ session });
      return this.view(record, item);
    });
  }

  finish(userId: string, id: string) {
    return this.mutate(userId, async (user, session, timeline) => {
      const { record, item } = await this.active(user, id, timeline, session);
      if (record.result) return this.view(record, item);
      if (record.answers.length !== record.total)
        throw new ConflictException('Answer every exercise before finishing');
      const correct = record.answers.filter((answer) => answer.correct).length;
      const outcome = grade(correct, record.total, item.kind);
      const xpEarned =
        outcome.passed && item.lesson
          ? await this.progressService.recordManagedPass(
              user,
              item.lesson,
              Math.floor(outcome.basisPoints / 100),
              session,
            )
          : 0;
      record.result = { ...outcome, correct, xpEarned };
      await record.save({ session });
      return this.view(record, item);
    });
  }

  history(userId: string, courseId: string, before?: string) {
    return this.connection.transaction(async (session) => {
      const user = await this.readUser(userId, session);
      const { course } = await this.content(courseId, session);
      if (!this.enrolled(user, course))
        throw new ForbiddenException('Course enrollment is required');
      const rows = await this.attempts
        .find({
          ...this.scope(user, courseId),
          result: { $exists: true },
          ...(before === undefined ? {} : { _id: { $lt: objectId(before) } }),
        })
        .select({
          _id: 1,
          unitId: 1,
          activityId: 1,
          kind: 1,
          contentRevision: 1,
          result: 1,
          updatedAt: 1,
        })
        .sort({ _id: -1 })
        .limit(30)
        .session(session)
        .lean();
      return rows.map((row) => ({
        id: row._id.toString(),
        unitId: row.unitId,
        activityId: row.activityId,
        kind: row.kind,
        contentRevision: row.contentRevision,
        result: row.result,
        finishedAt: row.updatedAt,
      }));
    });
  }

  private view(attempt: Attempt, item: Activity) {
    const current = item.exercises[attempt.answers.length];
    const last = attempt.answers.at(-1);
    const previous = last && item.exercises[attempt.answers.length - 1];
    const lessonFeedback =
      item.kind === 'lesson' && last && previous
        ? {
            exercise: exerciseView(previous),
            selected: last.choice,
            correct: last.correct,
            correctChoice: previous.correctChoice,
            explanation: previous.explanation,
          }
        : null;
    return {
      id: attempt._id.toString(),
      kind: item.kind,
      activityId: item.id,
      contentRevision: attempt.contentRevision,
      total: attempt.total,
      answered: attempt.answers.length,
      threshold: item.kind === 'lesson' ? lessonPass : assessmentPass,
      current: current ? exerciseView(current) : null,
      feedback: lessonFeedback,
      result: attempt.result ?? null,
      review:
        attempt.result && item.kind === 'lesson'
          ? attempt.answers.flatMap((answer, index) => {
              const exercise = item.exercises[index];
              return answer.correct
                ? []
                : [
                    {
                      exercise: exerciseView(exercise),
                      selected: answer.choice,
                      correctChoice: exercise.correctChoice,
                      explanation: exercise.explanation,
                      objective: answer.objective,
                    },
                  ];
            })
          : [],
      objectives: attempt.result
        ? [
            ...new Set(
              attempt.answers.flatMap((a) =>
                !a.correct && a.objective ? [a.objective] : [],
              ),
            ),
          ]
        : [],
    };
  }
}
