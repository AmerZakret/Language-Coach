import {
  Body,
  Controller,
  Delete,
  Get,
  Post,
  Query,
  UseGuards,
  Req,
  Header,
  Headers,
  Optional,
  Res,
} from '@nestjs/common';
import { AiCoachService } from './ai-coach.service';
import { ChatDto } from './dto/chat.dto';
import { WritingDto } from './dto/writing.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbusePolicy } from '../security/abuse-policy';
import type { Request, Response } from 'express';
import { WritingReportProof } from '../beta/writing-report-proof';
import type { Types } from 'mongoose';

type CoachRequest = Request & { user: { _id: Types.ObjectId } };

@Controller('ai-coach')
@UseGuards(JwtAuthGuard)
export class AiCoachController {
  constructor(
    private readonly aiCoachService: AiCoachService,
    @Optional() private readonly reportProof?: WritingReportProof,
  ) {}

  @Get('availability')
  @Header('Cache-Control', 'no-store')
  availability() {
    return this.aiCoachService.availability();
  }

  @Post('chat')
  @AbusePolicy('provider')
  async chat(
    @Body() chatDto: ChatDto,
    @Req() req: CoachRequest,
    @Headers('x-idempotency-key') operationId: string,
  ) {
    const userId = req.user._id.toString();
    return this.aiCoachService.sendMessage(
      userId,
      chatDto.message,
      chatDto.language,
      chatDto.targetLanguage,
      operationId,
    );
  }

  @Post('writing-check')
  @Header('Cache-Control', 'private, no-store')
  @AbusePolicy('provider')
  async writingCheck(
    @Body() writingDto: WritingDto,
    @Req() req: CoachRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const userId = req.user._id.toString();
    const result = await this.aiCoachService.checkWriting(
      userId,
      writingDto.topic,
      writingDto.text,
      writingDto.language,
      writingDto.targetLanguage,
    );
    if (this.reportProof && typeof result.feedback === 'string') {
      response.setHeader(
        'X-Lugani-Report-Proof',
        this.reportProof.issue(
          userId,
          [
            result.feedback.slice(0, 160),
            result.improvedVersion?.slice(0, 140),
            result.corrections
              ?.map((item) => item.correction)
              .join(' ')
              .slice(0, 98),
          ]
            .filter(Boolean)
            .join('\n'),
        ),
      );
    }
    return result;
  }

  @Get('history')
  @Header('Cache-Control', 'private, no-store')
  async getHistory(
    @Query('targetLanguage') targetLanguage: string,
    @Req() req: CoachRequest,
  ) {
    const userId = req.user._id.toString();
    return this.aiCoachService.getHistory(userId, targetLanguage);
  }

  @Delete('clear')
  async clearHistory(
    @Headers('x-idempotency-key') operationId: string,
    @Query('targetLanguage') targetLanguage: string,
    @Req() req: CoachRequest,
  ) {
    const userId = req.user._id.toString();
    return this.aiCoachService.clearHistory(
      userId,
      targetLanguage,
      operationId,
    );
  }
}
