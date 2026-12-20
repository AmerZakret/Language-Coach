import {
  Body,
  BadRequestException,
  Controller,
  Get,
  Header,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  Equals,
  IsIn,
  IsInt,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { learningId, type AttemptKind } from './learning-content';
import { LearningService } from './learning.service';

class StartAttemptDto {
  @Matches(learningId) unitId: string;
  @IsIn(['lesson', 'checkpoint', 'skip']) kind: AttemptKind;
  @ValidateIf(
    (value: StartAttemptDto) =>
      value.lessonId !== undefined || value.kind === 'lesson',
  )
  @Matches(learningId)
  lessonId?: string;
  @ValidateIf((value: StartAttemptDto) => value.retryOf !== undefined)
  @Matches(/^[a-f0-9]{24}$/u)
  retryOf?: string;
}

class AnswerDto {
  @Matches(learningId) exerciseId: string;
  @Equals(1) revision: 1;
  @Equals('single_choice') kind: 'single_choice';
  @IsInt() @Min(0) @Max(11) choice: number;
}

type LearningRequest = { user: { _id: { toString(): string } } };

function emptyBody(value: unknown) {
  if (
    value !== undefined &&
    (!value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).length)
  ) {
    throw new BadRequestException(
      'This operation requires an empty request body',
    );
  }
}

@Controller('progress/learning')
@UseGuards(JwtAuthGuard)
export class LearningController {
  constructor(private readonly learning: LearningService) {}

  @Get('courses')
  @Header('Cache-Control', 'no-store')
  catalog(
    @Req() req: LearningRequest,
    @Query('targetLanguage') language: string,
  ) {
    return this.learning.catalog(req.user._id.toString(), language);
  }

  @Post('courses/:courseId/enroll')
  @Header('Cache-Control', 'no-store')
  enroll(
    @Req() req: LearningRequest,
    @Param('courseId') courseId: string,
    @Body() body: unknown,
  ) {
    emptyBody(body);
    return this.learning.enroll(req.user._id.toString(), courseId);
  }

  @Post('courses/:courseId/attempts')
  @Header('Cache-Control', 'no-store')
  start(
    @Req() req: LearningRequest,
    @Param('courseId') courseId: string,
    @Body() dto: StartAttemptDto,
  ) {
    return this.learning.start(req.user._id.toString(), courseId, dto);
  }

  @Post('attempts/:id/answer')
  @Header('Cache-Control', 'no-store')
  answer(
    @Req() req: LearningRequest,
    @Param('id') id: string,
    @Body() dto: AnswerDto,
  ) {
    return this.learning.answer(
      req.user._id.toString(),
      id,
      dto.exerciseId,
      dto,
    );
  }

  @Post('attempts/:id/finish')
  @Header('Cache-Control', 'no-store')
  finish(
    @Req() req: LearningRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    emptyBody(body);
    return this.learning.finish(req.user._id.toString(), id);
  }

  @Get('courses/:courseId/history')
  @Header('Cache-Control', 'no-store')
  history(
    @Req() req: LearningRequest,
    @Param('courseId') courseId: string,
    @Query('before') before?: string,
  ) {
    return this.learning.history(req.user._id.toString(), courseId, before);
  }
}
