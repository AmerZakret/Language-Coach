import { Type } from 'class-transformer';
import { IsOptional, IsString, IsInt, Min, MaxLength, IsIn } from 'class-validator';

import { CommunityRulesDto } from './create-community-post.dto';

export class UpdateCommunityPostDto extends CommunityRulesDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedRevision: number;
  @IsString()
  @IsOptional()
  @MaxLength(1000, { message: 'Text cannot exceed 1000 characters' })
  text?: string;

  @IsOptional()
  @IsIn([true, false, 'true', 'false'])
  removeImage?: boolean | string;
}
