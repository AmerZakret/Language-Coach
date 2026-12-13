import { IsTargetLanguage } from '../../common/target-language';
import {
  Equals,
  ValidateIf,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CommunityRulesDto {
  @ValidateIf(
    (_dto, value: unknown) =>
      process.env.NODE_ENV === 'production' || value !== undefined,
  )
  @Equals('community-v1')
  acceptedRules?: string;
}

export class CreateCommunityPostDto extends CommunityRulesDto {
  @IsString()
  @IsNotEmpty()
  @IsTargetLanguage()
  learningLanguage: string;

  @IsString()
  @IsOptional()
  @MaxLength(1000, { message: 'Text cannot exceed 1000 characters' })
  text?: string;
}
