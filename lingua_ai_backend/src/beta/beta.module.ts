import { Global, Module } from '@nestjs/common';
import { MutationTimelineModule } from '../operations/mutation-timeline';
import { BetaController } from './beta.controller';
import { BetaAccountController } from './beta-account.controller';
import { BetaService } from './beta.service';
import { WritingReportProof } from './writing-report-proof';

@Global()
@Module({
  imports: [MutationTimelineModule],
  controllers: [BetaController, BetaAccountController],
  providers: [BetaService, WritingReportProof],
  exports: [WritingReportProof],
})
export class BetaModule {}
