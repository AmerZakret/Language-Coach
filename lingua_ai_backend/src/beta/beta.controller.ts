import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AbusePolicy } from '../security/abuse-policy';
import { BetaService } from './beta.service';
import { ReportDto, ResolutionDto } from './beta.dto';

type MemberRequest = Request & { user: { id: string } };

@Controller('beta')
@UseGuards(JwtAuthGuard)
export class BetaController {
  constructor(private readonly beta: BetaService) {}

  @Get('blocks')
  @Header('Cache-Control', 'private, no-store')
  blocks(@Req() request: MemberRequest) {
    return this.beta.blocks(request.user.id);
  }

  @Put('blocks/:id')
  @AbusePolicy('report')
  block(@Req() request: MemberRequest, @Param('id') id: string) {
    return this.beta.setBlock(request.user.id, id, true);
  }

  @Delete('blocks/:id')
  @AbusePolicy('report')
  unblock(@Req() request: MemberRequest, @Param('id') id: string) {
    return this.beta.setBlock(request.user.id, id, false);
  }

  @Post('reports')
  @AbusePolicy('report')
  @HttpCode(202)
  report(@Req() request: MemberRequest, @Body() body: ReportDto) {
    return this.beta.report(request.user.id, body);
  }

  @Get('moderation/reports')
  @Header('Cache-Control', 'private, no-store')
  pending(@Req() request: MemberRequest) {
    return this.beta.pendingReports(request.user.id);
  }

  @Post('moderation/reports/:id')
  @HttpCode(200)
  resolve(
    @Req() request: MemberRequest,
    @Param('id') id: string,
    @Body() body: ResolutionDto,
  ) {
    return this.beta.resolve(request.user.id, id, body.action);
  }

  @Get('privacy/deletions')
  @Header('Cache-Control', 'private, no-store')
  deletions(@Req() request: MemberRequest) {
    return this.beta.pendingDeletions(request.user.id);
  }

  @Post('privacy/deletions/:id')
  @HttpCode(200)
  fulfill(@Req() request: MemberRequest, @Param('id') id: string) {
    return this.beta.fulfillDeletion(request.user.id, id);
  }
}
