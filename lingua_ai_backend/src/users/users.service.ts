import { MutationTimeline } from '../operations/mutation-timeline';
import { targetLanguageCode } from '../common/target-language';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { betaRecords, sessionRecordId } from '../beta/beta-records';
import { User } from './schemas/user.schema';

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    private readonly timeline: MutationTimeline,
  ) {}

  async findByEmail(email: string): Promise<User | null> {
    return this.userModel.findOne({ email }).exec();
  }

  async create(
    name: string,
    email: string,
    passwordHash: string,
    isGuest = false,
  ): Promise<User> {
    return this.timeline.transaction('account-create', (session) => {
      // A transaction retry needs a new document: aborted saves change isNew.
      const user = new this.userModel({
        name,
        email,
        passwordHash,
        isGuest,
        level: 'Beginner',
        totalXp: 0,
        streak: 0,
        targetLanguage: 'en',
      });
      return user.save({ session });
    });
  }

  async findById(id: string, bearer?: string): Promise<User | null> {
    const user = await this.userModel.findById(id).read('primary').exec();
    if (!user || user.restrictedAt || user.deletedAt) return null;
    if (
      bearer &&
      (await betaRecords(this.userModel.db).findOne(
        { _id: sessionRecordId(bearer) },
        {
          projection: { _id: 1 },
          maxTimeMS: 3000,
          signal: AbortSignal.timeout(3500),
          readPreference: 'primary',
          readConcern: { level: 'majority' },
        },
      ))
    )
      return null;
    return user;
  }

  async updateProfile(
    userId: string,
    name?: string,
    targetLanguage?: string,
  ): Promise<User | null> {
    return this.timeline.transaction('profile', async (session) => {
      const user = await this.userModel
        .findById(userId)
        .session(session)
        .exec();
      if (!user) return null;
      if (name !== undefined) user.name = name;
      if (targetLanguage !== undefined)
        user.targetLanguage = targetLanguageCode(targetLanguage);
      return user.save({ session });
    });
  }
}
