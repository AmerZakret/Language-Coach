import {
  GeminiTextProvider,
  geminiConfiguration,
  type TutorContext,
} from '../operations/gemini-text-provider';
import { ServiceUnavailableException } from '@nestjs/common';
import {
  targetLanguageCode,
  targetLanguageQuery,
  languageResponse,
} from '../common/target-language';
import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { ChatMessage } from './schemas/chat-message.schema';
import { MutationReceipts } from '../common/mutation-receipt';
import { ChatBarrier } from './schemas/chat-barrier.schema';
import { User } from '../users/schemas/user.schema';
import { initializeDevelopmentIndexes } from '../operations/schema-startup';
import { featureEnabled } from '../config/runtime-config';
import { ProviderBudget } from '../security/provider-budget';

interface ParsedAIResponse {
  reply: string;
  correction: string;
}

@Injectable()
export class AiCoachService {
  constructor(
    private configService: ConfigService,
    @InjectModel(ChatMessage.name)
    private chatMessageModel: Model<ChatMessage>,
    @InjectModel(User.name)
    private userModel: Model<User>,
    private readonly receipts: MutationReceipts,
    @InjectModel(ChatBarrier.name)
    private readonly barriers: Model<ChatBarrier>,
    @Optional() private readonly budget?: ProviderBudget,
  ) {}

  availability() {
    const enabled = featureEnabled(this.configService, 'AI_ENABLED');
    return {
      available: enabled && Boolean(geminiConfiguration(this.configService)),
    };
  }

  async onModuleInit() {
    await initializeDevelopmentIndexes(this.barriers);
  }

  /**
   * Resolve only the MongoDB identity supplied by an authenticated controller.
   */
  private async findUser(userId: string): Promise<User> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new NotFoundException('Authenticated user not found');
    }
    const user = await this.userModel.findById(userId).exec();
    if (!user) throw new NotFoundException('Authenticated user not found');
    return user;
  }

  /**
   * Main AI Coach Chat Handler:
   * 1. Resolves the authenticated user profile.
   * 2. Resolves API configuration and system instructions (translated explanations for TR interface).
   * 3. Submits user message securely to Gemini API requesting structured JSON.
   * 4. Parses the reply, checks grammar, and saves records to MongoDB.
   */
  async sendMessage(
    userId: string,
    message: string,
    language: string,
    targetLanguage?: string,
    operationId?: string,
  ) {
    const user = await this.findUser(userId);
    const targetCode = targetLanguageCode(targetLanguage ?? 'en');
    let generated: ParsedAIResponse | undefined;
    let inferredContext: string | undefined;
    return this.receipts.execute(
      userId,
      operationId,
      'ai-send',
      { message, language, targetLanguage: targetCode },
      async (session) => {
        // Every send and clear writes the same owner/language barrier. MongoDB
        // retries conflicting transactions, giving committed operations a total
        // order. A completed receipt bypasses both provider and history writes.
        await this.advanceBarrier(userId, targetCode, session);
        const history = await this.chatMessageModel
          .find({
            userId: user._id.toString(),
            targetLanguage: targetLanguageQuery(targetCode),
          })
          .sort({ createdAt: -1, _id: -1 })
          .limit(6)
          .select('role message')
          .session(session)
          .lean()
          .exec();
        const context = history.reverse().map(({ role, message }) => ({
          role,
          message: message.slice(0, 500),
        }));
        const serialized = JSON.stringify(context);
        if (generated && inferredContext !== serialized) {
          throw new ServiceUnavailableException({
            code: 'RETRYABLE_SERVER_FAILURE',
            message: 'Conversation changed before this reply could be saved.',
          });
        }
        inferredContext = serialized;
        generated ??= await this.generateReply(
          message,
          language,
          targetCode,
          context,
        );
        const savedUserMsg = new this.chatMessageModel({
          userId: user._id.toString(),
          targetLanguage: targetCode,
          role: 'user',
          message,
        });
        const savedAssistantMsg = new this.chatMessageModel({
          userId: user._id.toString(),
          targetLanguage: targetCode,
          role: 'assistant',
          message: generated.reply,
        });
        await savedUserMsg.save({ session });
        await savedAssistantMsg.save({ session });
        return {
          userMessage: savedUserMsg,
          assistantMessage: savedAssistantMsg,
          reply: generated.reply,
          correction: generated.correction,
          saved: true,
        };
      },
    );
  }

  private async advanceBarrier(
    userId: string,
    targetLanguage: string,
    session: ClientSession,
  ) {
    await this.barriers
      .updateOne(
        { userId, targetLanguage },
        { $setOnInsert: { revision: 0 } },
        { upsert: true, session },
      )
      .exec();
    const result = await this.barriers
      .updateOne(
        { userId, targetLanguage },
        { $inc: { revision: 1 } },
        { session },
      )
      .exec();
    if (result.matchedCount !== 1)
      throw new ServiceUnavailableException({
        code: 'RETRYABLE_SERVER_FAILURE',
        message:
          'History ordering could not be acknowledged. Retry the same operation.',
      });
  }

  private generateReply(
    message: string,
    language: string,
    targetCode: ReturnType<typeof targetLanguageCode>,
    history?: TutorContext,
  ): Promise<ParsedAIResponse> {
    return new GeminiTextProvider(
      this.configService,
      this.budget,
    ).generateReply(message, language, targetCode, history);
  }

  async checkWriting(
    userId: string,
    topic: string,
    text: string,
    language: string,
    targetLanguage: string,
  ) {
    await this.findUser(userId);
    return new GeminiTextProvider(this.configService, this.budget).checkWriting(
      topic,
      text,
      language,
      targetLanguage,
    );
  }

  /**
   * Fetches chat history between specific user and AI coach.
   * Sorted chronologically and limited to most recent 50 messages to save database packet size.
   */
  async getHistory(userId: string, targetLanguage: string) {
    const user = await this.findUser(userId);

    const targetCode = targetLanguageCode(targetLanguage ?? 'en');
    return this.chatMessageModel
      .find({
        userId: user._id.toString(),
        targetLanguage: targetLanguageQuery(targetCode),
      })
      .sort({ createdAt: -1, _id: -1 })
      .limit(50)
      .exec()
      .then((messages) => messages.reverse().map(languageResponse));
  }

  /**
   * Deletes all chat history log mappings for a user.
   */
  async clearHistory(
    userId: string,
    targetLanguage: string,
    operationId?: string,
  ) {
    const user = await this.findUser(userId);
    const targetCode = targetLanguageCode(targetLanguage ?? 'en');
    return this.receipts.execute(
      userId,
      operationId,
      'ai-clear',
      { targetLanguage: targetCode },
      async (session) => {
        await this.advanceBarrier(userId, targetCode, session);
        const deleted = await this.chatMessageModel
          .deleteMany(
            {
              userId: user._id.toString(),
              targetLanguage: targetLanguageQuery(targetCode),
            },
            { session },
          )
          .exec();
        return { success: true, deletedCount: deleted.deletedCount };
      },
    );
  }
}
