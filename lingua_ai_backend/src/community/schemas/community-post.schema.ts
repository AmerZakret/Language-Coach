import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class CommunityPost extends Document {
  @Prop({ required: true })
  userId: string;

  @Prop({ required: true })
  userName: string;

  @Prop({ required: true })
  learningLanguage: string;

  @Prop()
  text?: string;

  @Prop()
  hiddenAt?: Date;

  @Prop()
  imageUrl?: string;

  @Prop({ type: [String], default: [] })
  likes: string[];

  @Prop({ default: 0 })
  likesCount: number;

  @Prop({ default: 0 })
  revision: number;
}

export const CommunityPostSchema = SchemaFactory.createForClass(CommunityPost);
CommunityPostSchema.index({ hiddenAt: 1, createdAt: -1, _id: -1 });
CommunityPostSchema.index({
  learningLanguage: 1,
  hiddenAt: 1,
  createdAt: -1,
  _id: -1,
});
CommunityPostSchema.index({ imageUrl: 1 });
CommunityPostSchema.index({ userId: 1 });
export type CommunityPostDocument = CommunityPost & Document;
