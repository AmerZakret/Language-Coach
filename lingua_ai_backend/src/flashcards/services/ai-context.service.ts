import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProviderBudget } from '../../security/provider-budget';
import { GeminiTextProvider } from '../../operations/gemini-text-provider';
@Injectable()
export class AiContextService {
  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly budget?: ProviderBudget,
  ) {}
  generateContext(word: string, translation: string, targetLanguage: string) {
    return new GeminiTextProvider(
      this.configService,
      this.budget,
    ).generateContext(word, translation, targetLanguage);
  }
}
