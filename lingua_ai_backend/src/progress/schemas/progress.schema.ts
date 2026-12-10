import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

@Schema({ timestamps: true })
export class Progress extends Document {
  declare createdAt?: Date;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  userId: string;

  @Prop({ required: true })
  lessonId: string;

  @Prop({ default: 'completed' })
  status: string;

  @Prop({ required: true })
  score: number;

  @Prop({ required: true })
  targetLanguage: string;

  // Future awards only: no defaults or backfill for historical completions.
  @Prop({ type: Number, min: 0, validate: Number.isSafeInteger })
  awardedXp?: number;

  @Prop({ type: Number, min: 0, validate: Number.isSafeInteger })
  progressEpoch?: number;
}

export const ProgressSchema = SchemaFactory.createForClass(Progress);
ProgressSchema.index({ userId: 1, lessonId: 1 }, { unique: true });
