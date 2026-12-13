import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { ExtractJwt } from 'passport-jwt';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbusePolicy } from '../security/abuse-policy';
import { BetaService } from './beta.service';
import { DeletionDto, RecoveryDto } from './beta.dto';

type MemberRequest = Request & { user: { id: string } };

@Controller('auth')
export class BetaAccountController {
  constructor(private readonly beta: BetaService) {}

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @HttpCode(200)
  logout(@Req() request: MemberRequest) {
    const bearer = ExtractJwt.fromAuthHeaderAsBearerToken()(request);
    if (!bearer) throw new UnauthorizedException();
    return this.beta.logout(request.user.id, bearer);
  }

  @Post('recovery')
  @AbusePolicy('recovery')
  @HttpCode(202)
  recovery(@Body() body: RecoveryDto) {
    return this.beta.requestRecovery(body.email);
  }

  @Get('deletion')
  @UseGuards(JwtAuthGuard)
  @Header('Cache-Control', 'private, no-store')
  status(@Req() request: MemberRequest) {
    return this.beta.deletionStatus(request.user.id);
  }

  @Post('deletion')
  @UseGuards(JwtAuthGuard)
  @AbusePolicy('report')
  @HttpCode(202)
  deletion(@Req() request: MemberRequest, @Body() body: DeletionDto) {
    return this.beta.requestDeletion(
      request.user.id,
      body.password,
      body.confirmGuestRemoval,
    );
  }
}
