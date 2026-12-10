import { IsInt, Max, Min, ValidateIf } from 'class-validator';

export class ReviewFlashcardDto {
  @IsInt()
  @Min(0)
  @Max(5)
  score: number;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  expectedRevision?: number;
}
