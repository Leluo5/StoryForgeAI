import { describe, expect, it } from 'vitest';
import {
  curlModelImportRequestSchema,
  curlModelPreviewRequestSchema,
  curlModelPreviewResponseSchema,
  curlModelReplaceRequestSchema,
  curlModelImportResponseSchema,
  curlModelReplaceResponseSchema,
  modelConnectionSummarySchema,
  curlTemplateSchema,
  curlModelErrorCodes,
  CURL_TEXT_MAX_BYTES,
  CURL_HEADER_MAX_COUNT
} from './curl-model';

const summarySample = {
  method: 'POST',
  host: 'api.openai.com',
  path: '/v1/chat/completions',
  headers: ['authorization', 'content-type'],
  body_fields: ['model', 'messages'],
  model: 'gpt-4o-mini',
  auth: 'bearer' as const,
  has_credential: true
};

describe('curl-model contracts', () => {
  describe('modelConnectionSummarySchema', () => {
    it('parses a full summary', () => {
      const parsed = modelConnectionSummarySchema.parse(summarySample);
      expect(parsed.host).toBe('api.openai.com');
      expect(parsed.auth).toBe('bearer');
      expect(parsed.has_credential).toBe(true);
    });

    it('rejects missing host', () => {
      const { host: _host, ...rest } = summarySample;
      expect(() => modelConnectionSummarySchema.parse(rest)).toThrow();
    });

    it('rejects too many headers', () => {
      const bad = {
        ...summarySample,
        headers: Array.from({ length: CURL_HEADER_MAX_COUNT + 1 }, (_, i) => `h${i}`)
      };
      expect(() => modelConnectionSummarySchema.parse(bad)).toThrow();
    });
  });

  describe('curlTemplateSchema', () => {
    it('parses a full template', () => {
      const parsed = curlTemplateSchema.parse({
        type: 'curl_openai_chat',
        protocol_version: 1,
        method: 'POST',
        url: 'https://api.openai.com/v1/chat/completions',
        headers: { authorization: 'Bearer sk-xxx', 'content-type': 'application/json' },
        body: { model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] },
        auth: 'bearer'
      });
      expect(parsed.type).toBe('curl_openai_chat');
      expect(parsed.body.model).toBe('gpt-4o-mini');
    });

    it('rejects non-POST method', () => {
      expect(() =>
        curlTemplateSchema.parse({
          type: 'curl_openai_chat',
          protocol_version: 1,
          method: 'GET',
          url: 'https://api.openai.com/v1/chat/completions',
          headers: {},
          body: {},
          auth: 'none'
        })
      ).toThrow();
    });
  });

  describe('curlModelImportRequestSchema', () => {
    it('accepts valid import', () => {
      const parsed = curlModelImportRequestSchema.parse({
        curl: 'curl -X POST https://api.openai.com/v1/chat/completions -H "Authorization: Bearer sk-xxx" -d \'{"model":"gpt-4o-mini","messages":[]}\'',
        name: 'GPT-4o Mini',
        model_id: 'gpt-4o-mini'
      });
      expect(parsed.name).toBe('GPT-4o Mini');
      expect(parsed.model_id).toBe('gpt-4o-mini');
      expect(parsed.provider).toBe('other');
    });

    it('rejects empty curl', () => {
      expect(() => curlModelImportRequestSchema.parse({ curl: '', name: 'x', model_id: 'm' })).toThrow();
    });

    it('rejects oversized curl', () => {
      expect(() =>
        curlModelImportRequestSchema.parse({ curl: 'a'.repeat(CURL_TEXT_MAX_BYTES + 1), name: 'x', model_id: 'm' })
      ).toThrow();
    });

    it('rejects invalid model_id', () => {
      expect(() => curlModelImportRequestSchema.parse({ curl: 'curl x', name: 'x', model_id: 'bad id!' })).toThrow();
    });
  });

  describe('curlModelPreviewRequestSchema', () => {
    it('accepts valid preview', () => {
      expect(curlModelPreviewRequestSchema.parse({ curl: 'curl https://x.com' }).curl).toBe('curl https://x.com');
    });

    it('rejects empty curl', () => {
      expect(() => curlModelPreviewRequestSchema.parse({ curl: '' })).toThrow();
    });
  });

  describe('curlModelReplaceRequestSchema', () => {
    it('accepts valid replace', () => {
      expect(curlModelReplaceRequestSchema.parse({ curl: 'curl https://x.com' }).curl).toBe('curl https://x.com');
    });
  });

  describe('response schemas', () => {
    it('parses preview response', () => {
      const parsed = curlModelPreviewResponseSchema.parse({
        summary: summarySample,
        suggested: { model_id: 'gpt-4o-mini', provider: 'openai' }
      });
      expect(parsed.suggested.model_id).toBe('gpt-4o-mini');
    });

    it('parses import response', () => {
      const parsed = curlModelImportResponseSchema.parse({
        model_id: '11111111-1111-4111-8111-111111111111',
        connection_type: 'curl_openai_chat',
        summary: summarySample
      });
      expect(parsed.connection_type).toBe('curl_openai_chat');
    });

    it('parses replace response', () => {
      const parsed = curlModelReplaceResponseSchema.parse({
        model_id: '11111111-1111-4111-8111-111111111111',
        summary: summarySample
      });
      expect(parsed.summary.host).toBe('api.openai.com');
    });
  });

  describe('error codes', () => {
    it('includes cURL specific codes', () => {
      expect(curlModelErrorCodes).toContain('CURL_PARSE_FAILED');
      expect(curlModelErrorCodes).toContain('CURL_PROTOCOL_UNSUPPORTED');
      expect(curlModelErrorCodes).toContain('CURL_ENDPOINT_BLOCKED');
      expect(curlModelErrorCodes).toContain('MODEL_ENCRYPTION_NOT_CONFIGURED');
      expect(curlModelErrorCodes).toContain('MODEL_CONNECTION_NOT_FOUND');
    });
  });
});
