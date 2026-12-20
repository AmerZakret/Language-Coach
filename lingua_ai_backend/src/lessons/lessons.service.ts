import { targetLanguageQuery } from '../common/target-language';
import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Lesson } from './schemas/lesson.schema';
import { lessonLevelOrder } from './lesson-progression';

@Injectable()
export class LessonsService {
  constructor(
    @InjectModel(Lesson.name) private readonly lessonModel: Model<Lesson>,
  ) {}

  async findAll(targetLanguage?: string, level?: string): Promise<Lesson[]> {
    const filter: Record<string, unknown> = { delivery: { $ne: 'managed' } };
    if (targetLanguage !== undefined)
      filter.targetLanguage = targetLanguageQuery(targetLanguage);
    if (level !== undefined && typeof level !== 'string') {
      throw new BadRequestException('Invalid lesson level');
    }
    if (level) filter.level = level;

    const lessons = await this.lessonModel.find(filter).lean();

    // Sort in memory to correctly use custom level weights + order
    return lessons.sort((a, b) => {
      const weightA = lessonLevelOrder(a.level);
      const weightB = lessonLevelOrder(b.level);

      if (weightA !== weightB) {
        return weightA - weightB;
      }
      return (a.order || 0) - (b.order || 0) || a.id.localeCompare(b.id);
    });
  }

  async findOne(id: string): Promise<Lesson | null> {
    return this.lessonModel
      .findOne({ id, delivery: { $ne: 'managed' } })
      .lean();
  }
}
