/** Grok requests use the shared chat completions contract. */

import {
  BaseProvider,
  type GenerateRequest,
  type GenerateResponse,
} from './base-provider';
import {
  AI_PROVIDERS,
  getGrokHeaders,
  buildGrokBody,
  parseGrokResponse,
} from 'obsidian-llm-shared';

const GROK_API_URL = `${AI_PROVIDERS.grok.endpoint}/chat/completions`;

export class GrokProvider extends BaseProvider {
  constructor(apiKey: string, modelId: string, private readonly reasoningEffort?: 'none') {
    super(apiKey, modelId);
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    if (!this.apiKey) {
      return {
        success: false,
        error: { message: 'Grok API 키가 설정되지 않았습니다.', code: 'NO_API_KEY' },
      };
    }

    try {
      const body = buildGrokBody(request.messages, this.modelId, {
        reasoningEffort: this.reasoningEffort,
        maxTokens: request.maxTokens,
        temperature: request.temperature,
      });

      const json = await this.httpRequest(
        GROK_API_URL,
        getGrokHeaders(this.apiKey),
        body
      );

      const result = parseGrokResponse(json);
      if (!result.success) {
        return { success: false, error: { message: result.error ?? 'Parse error', code: 'PARSE_ERROR' } };
      }

      return { success: true, content: result.text };
    } catch (error) {
      return { success: false, error: this.normalizeError(error) };
    }
  }
}
