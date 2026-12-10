import {
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsTargetLanguage } from '../../common/target-language';

export class CompleteLessonDto {
  @IsNotEmpty()
  @IsString()
  lessonId: string;

  @IsInt()
  @Min(0)
  @Max(100)
  score: number;

  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  progressEpoch: number;

  // Older clients did not send this field. Their awards still use the lesson's
  // authoritative language.
  @ValidateIf((_, value) => value !== undefined)
  @IsTargetLanguage()
  targetLanguage?: string;
}
