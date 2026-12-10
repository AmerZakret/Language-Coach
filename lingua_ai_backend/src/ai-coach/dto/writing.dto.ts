import { IsTargetLanguage } from '../../common/target-language';
import {
  IsIn,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class WritingDto {
  @IsNotEmpty()
  @IsString()
  @MaxLength(200)
  @Matches(/\S/u)
  topic: string;

  @IsNotEmpty()
  @IsString()
  @MaxLength(1000)
  @Matches(/\S/u)
  text: string;

  @IsNotEmpty()
  @IsString()
  @IsIn(['en', 'tr'])
  language: string;

  @IsNotEmpty()
  @IsString()
  @IsTargetLanguage()
  targetLanguage: string;
}
