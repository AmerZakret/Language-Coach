import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

const reasons = [
  'harassment',
  'hate',
  'sexual',
  'violence',
  'spam',
  'other',
] as const;

export class ReportDto {
  @IsIn(['post', 'chat', 'writing'])
  kind: 'post' | 'chat' | 'writing';

  @IsString()
  @MaxLength(3300)
  target: string;

  @IsIn(reasons)
  reason: (typeof reasons)[number];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  explanation?: string;
}

export class ResolutionDto {
  @IsIn(['dismiss', 'record', 'hide', 'restrict'])
  action: 'dismiss' | 'record' | 'hide' | 'restrict';
}

export class RecoveryDto {
  @IsEmail()
  @MaxLength(254)
  email: string;
}

export class DeletionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password: string;
}
