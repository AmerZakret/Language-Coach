import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Lesson, LessonSchema } from '../lessons/schemas/lesson.schema';
import { MutationTimelineModule } from '../operations/mutation-timeline';
import { ProgressModule } from '../progress/progress.module';
import { Progress, ProgressSchema } from '../progress/schemas/progress.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { LearningController } from './learning.controller';
import {
  attemptModel,
  courseModel,
  LearningAttemptSchema,
  LearningCourseSchema,
} from './learning.schema';
import { LearningService } from './learning.service';

@Module({
  imports: [
    ProgressModule,
    MutationTimelineModule,
    MongooseModule.forFeature([
      { name: courseModel, schema: LearningCourseSchema },
      { name: attemptModel, schema: LearningAttemptSchema },
      { name: Lesson.name, schema: LessonSchema },
      { name: User.name, schema: UserSchema },
      { name: Progress.name, schema: ProgressSchema },
    ]),
  ],
  controllers: [LearningController],
  providers: [LearningService],
})
export class LearningModule {}
