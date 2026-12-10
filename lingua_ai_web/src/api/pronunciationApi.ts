import type { TargetLanguageCode, TargetLanguage } from '../types/language';
import { targetLanguageCode } from '../utils/targetLanguage';
import apiClient from './apiClient';

export interface PronunciationAssessmentResult {
  targetText: string;
  recognizedText: string;
  targetLanguage: TargetLanguageCode;
  pronunciationScore: number;
  result: 'correct' | 'almost' | 'try_again';
  aiFeedback: string;
  provider: string;
}

export interface AssessPronunciationRequest {
  audio: Blob | File;
  targetText: string;
  targetLanguage: TargetLanguageCode | TargetLanguage;
  nativeTranslation?: string;
  nativeLanguage?: string;
  sourceType?: 'flashcard' | 'lesson' | 'manual';
}

export const assessPronunciation = async (
  request: AssessPronunciationRequest,
  signal?: AbortSignal,
): Promise<PronunciationAssessmentResult> => {
  const formData = new FormData();
  const extension = ({ 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg' } as Record<string, string>)[request.audio.type.split(';')[0]];
  if (!extension) throw new Error('Unsupported recording format');
  formData.append('audio', request.audio, `audio.${extension}`);
  formData.append('targetText', request.targetText);
  formData.append('targetLanguage', targetLanguageCode(request.targetLanguage));
  
  if (request.nativeTranslation) {
    formData.append('nativeTranslation', request.nativeTranslation);
  }
  if (request.nativeLanguage) {
    formData.append('nativeLanguage', request.nativeLanguage);
  }
  if (request.sourceType) {
    formData.append('sourceType', request.sourceType);
  }

  const response = await apiClient.post<PronunciationAssessmentResult>(
    '/pronunciation/assess',
    formData,
    {
      signal,
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    },
  );
  return response.data;
};
