import { Schema, Types } from 'mongoose';
import {
  validateCourse,
  type AttemptKind,
  type Course,
} from './learning-content';

export const courseModel = 'LearningCourse';
export const attemptModel = 'LearningAttempt';

export const LearningCourseSchema = new Schema<Course>(
  {
    _id: { type: String, required: true },
    language: { type: String, required: true },
    level: { type: String, required: true },
    title: { type: Schema.Types.Mixed, required: true },
    revision: { type: Number, required: true },
    access: { type: String, enum: ['open', 'restricted'], required: true },
    state: {
      type: String,
      enum: ['draft', 'published', 'archived'],
      required: true,
    },
    units: { type: Schema.Types.Mixed, required: true },
  },
  { collection: 'learningcourses' },
);
LearningCourseSchema.pre('validate', function () {
  validateCourse(this);
});
LearningCourseSchema.index({ language: 1, state: 1 });

type SubmittedChoice = {
  exerciseId: string;
  choice: number;
  correct: boolean;
  objective?: string;
};
export type Attempt = {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  epoch: number;
  dataTimelineId: string;
  courseId: string;
  unitId: string;
  kind: AttemptKind;
  activityId: string;
  contentStamp: string;
  contentRevision: number;
  total: number;
  answers: SubmittedChoice[];
  result?: {
    basisPoints: number;
    passed: boolean;
    threshold: number;
    correct: number;
    xpEarned: number;
  };
  createdAt: Date;
  updatedAt: Date;
};

export const LearningAttemptSchema = new Schema<Attempt>(
  {
    userId: { type: Schema.Types.ObjectId, required: true },
    epoch: { type: Number, required: true },
    dataTimelineId: { type: String, required: true },
    courseId: { type: String, required: true },
    unitId: { type: String, required: true },
    kind: {
      type: String,
      enum: ['lesson', 'checkpoint', 'skip'],
      required: true,
    },
    activityId: { type: String, required: true },
    contentStamp: { type: String, required: true },
    contentRevision: { type: Number, required: true },
    total: { type: Number, required: true },
    answers: {
      type: [
        new Schema(
          {
            exerciseId: String,
            choice: Number,
            correct: Boolean,
            objective: String,
          },
          { _id: false },
        ),
      ],
      required: true,
    },
    result: {
      type: new Schema(
        {
          basisPoints: Number,
          passed: Boolean,
          threshold: Number,
          correct: Number,
          xpEarned: Number,
        },
        { _id: false },
      ),
    },
  },
  { timestamps: true, collection: 'learningattempts' },
);
LearningAttemptSchema.index({ userId: 1, epoch: 1, courseId: 1, _id: -1 });
