import { languageResponse } from '../common/target-language';
import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Put,
  Delete,
  Query,
  UseGuards,
  Req,
  Headers,
} from '@nestjs/common';
import { FlashcardsService } from './flashcards.service';
import { CreateFlashcardDto } from './dto/create-flashcard.dto';
import { UpdateFlashcardDto } from './dto/update-flashcard.dto';
import { ReviewFlashcardDto } from './dto/review-flashcard.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { FlashcardIdempotencyService } from './flashcard-idempotency.service';
import { AbusePolicy } from '../security/abuse-policy';
import type { User } from '../users/schemas/user.schema';

@Controller('flashcards')
@UseGuards(JwtAuthGuard)
export class FlashcardsController {
  constructor(
    private readonly flashcardsService: FlashcardsService,
    private readonly idempotency: FlashcardIdempotencyService,
  ) {}

  @Post()
  @AbusePolicy('flashcard-write')
  async create(
    @Body() createFlashcardDto: CreateFlashcardDto,
    @Req() req: { user: User },
    @Headers('x-idempotency-key') operationId?: string,
  ) {
    const userId = req.user._id.toString();
    return languageResponse(
      await this.idempotency.execute(
        userId,
        operationId,
        'create-flashcard',
        { ...createFlashcardDto, userId },
        (session) =>
          this.flashcardsService.create(
            userId,
            createFlashcardDto.targetWord,
            createFlashcardDto.turkishTranslation,
            createFlashcardDto.targetLanguage,
            createFlashcardDto.nativeLanguage,
            createFlashcardDto.nativeTranslation,
            createFlashcardDto.exampleSentence,
            createFlashcardDto.note,
            session,
          ),
      ),
    );
  }

  @Get('due')
  async getDue(
    @Query('targetLanguage') targetLanguage: string,
    @Req() req: { user: User },
  ) {
    const userId = req.user._id.toString();
    return this.flashcardsService.getDueCards(userId, targetLanguage);
  }

  @Get('all')
  async getAll(
    @Query('targetLanguage') targetLanguage: string,
    @Req() req: { user: User },
  ) {
    const userId = req.user._id.toString();
    return this.flashcardsService.getAll(userId, targetLanguage);
  }

  @Put(':id')
  @AbusePolicy('flashcard-write')
  async update(
    @Param('id') id: string,
    @Body() updateFlashcardDto: UpdateFlashcardDto,
    @Req() req: { user: User },
    @Headers('x-idempotency-key') operationId?: string,
  ) {
    const userId = req.user._id.toString();
    return languageResponse(
      await this.idempotency.execute(
        userId,
        operationId,
        'update-flashcard',
        { ...updateFlashcardDto, id },
        (session) =>
          this.flashcardsService.update(
            id,
            updateFlashcardDto.targetWord,
            updateFlashcardDto.turkishTranslation,
            updateFlashcardDto.targetLanguage,
            updateFlashcardDto.nativeLanguage,
            updateFlashcardDto.nativeTranslation,
            updateFlashcardDto.exampleSentence,
            updateFlashcardDto.note,
            userId,
            session,
          ),
      ),
    );
  }

  @Delete(':id')
  async delete(
    @Param('id') id: string,
    @Req() req: { user: User },
    @Headers('x-idempotency-key') operationId?: string,
  ) {
    const userId = req.user._id.toString();
    return this.idempotency.execute(
      userId,
      operationId,
      'delete-flashcard',
      { id },
      (session) => this.flashcardsService.delete(id, userId, session),
    );
  }

  @Put(':id/review')
  async review(
    @Param('id') id: string,
    @Body() reviewDto: ReviewFlashcardDto,
    @Req() req: { user: User },
    @Headers('x-idempotency-key') operationId?: string,
  ) {
    const { score, expectedRevision } = reviewDto;
    const userId = req.user._id.toString();
    return languageResponse(
      await this.idempotency.execute(
        userId,
        operationId,
        'review-flashcard',
        {
          id,
          score,
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        },
        (session) =>
          this.flashcardsService.review(
            id,
            score,
            userId,
            session,
            expectedRevision,
          ),
      ),
    );
  }
}
