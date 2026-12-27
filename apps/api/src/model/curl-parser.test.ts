import { describe, expect, it } from 'vitest';
import { parseCurlText, isBlockedEndpoint, buildConnectionSummary } from './curl-parser';
import { CurlParseError, CurlProtocolError, CurlEndpointBlockedError } from './curl-parser';

const VALID_CURL = [
  'curl -X POST https://api.openai.com/v1/chat/completions',
  '  -H "Authorization: Bearer sk-123"',
  '  -H "Content-Type: application/json"',
  '  -d \'{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hi"}],"temperature":0.7}\''
].join(' \\\n');

describe('curl-parser', () => {
  describe('parseCurlText', () => {
    it('parses a valid OpenAI chat completions curl with continuation lines', () => {
      const tpl = parseCurlText(VALID_CURL);
      expect(tpl.method).toBe('POST');
      expect(tpl.url).toBe('https://api.openai.com/v1/chat/completions');
      expect(tpl.headers.authorization).toBe('Bearer sk-123');
      expect(tpl.body.model).toBe('gpt-4o-mini');
      expect(tpl.body.messages).toEqual([{ role: 'user', content: 'hi' }]);
      expect(tpl.auth).toBe('bearer');
    });

    it('supports --request, --header, --data-raw, --url variants', () => {
      const tpl = parseCurlText(
        'curl --request POST --url https://api.deepseek.com/chat/completions ' +
          '--header "Authorization: Bearer dsk-x" --data-raw \'{"model":"deepseek-chat","messages":[]}\''
      );
      expect(tpl.method).toBe('POST');
      expect(tpl.headers.authorization).toBe('Bearer dsk-x');
      expect(tpl.body.model).toBe('deepseek-chat');
    });

    it('handles single-quoted body with apostrophe literal (shell single-quote is literal)', () => {
      // shell 单引号内反斜杠是字面量；JSON 内 it's 直接合法（apostrophe 在 JSON 字符串值内无需转义）
      const tpl = parseCurlText(
        `curl -X POST https://x.com/chat/completions -H 'Content-Type: application/json' ` +
          `-d '{"model":"m","messages":[{"role":"user","content":"it'"'"'s"}]}'`
      );
      expect((tpl.body.messages as Array<{ content: string }>)[0]!.content).toBe("it's");
    });

    it('preserves double quotes in single-quoted body', () => {
      const tpl = parseCurlText(
        `curl -X POST https://x.com/chat/completions -d '{"model":"m","messages":[{"role":"user","content":"say \\"hi\\""}]}'`
      );
      expect((tpl.body.messages as Array<{ content: string }>)[0]!.content).toBe('say "hi"');
    });

    it('rejects non-POST method', () => {
      expect(() => parseCurlText('curl -X GET https://api.openai.com/v1/chat/completions')).toThrow(CurlProtocolError);
    });

    it('rejects URL not ending with chat/completions', () => {
      expect(() => parseCurlText('curl -X POST https://api.openai.com/v1/models')).toThrow(CurlProtocolError);
    });

    it('rejects body without model', () => {
      expect(() =>
        parseCurlText('curl -X POST https://api.openai.com/v1/chat/completions -d \'{"messages":[]}\'')
      ).toThrow(CurlProtocolError);
    });

    it('rejects body without messages array', () => {
      expect(() =>
        parseCurlText('curl -X POST https://api.openai.com/v1/chat/completions -d \'{"model":"m"}\'')
      ).toThrow(CurlProtocolError);
    });

    it('rejects unsupported ambiguous option', () => {
      expect(() => parseCurlText('curl -X POST https://x.com/chat/completions -k -d \'{"model":"m","messages":[]}\'')).toThrow(
        CurlParseError
      );
    });

    it('rejects empty / non-curl text', () => {
      expect(() => parseCurlText('')).toThrow(CurlParseError);
      expect(() => parseCurlText('wget https://x.com')).toThrow(CurlParseError);
    });

    it('rejects too many headers', () => {
      const headers = Array.from({ length: 33 }, (_, i) => `-H "x-h${i}: v"`).join(' ');
      expect(() => parseCurlText(`curl -X POST https://x.com/chat/completions ${headers} -d '{"model":"m","messages":[]}'`)).toThrow(
        CurlParseError
      );
    });

    it('rejects blocked endpoint (localhost / private / metadata)', () => {
      expect(() => parseCurlText('curl -X POST http://127.0.0.1:8080/chat/completions -d \'{"model":"m","messages":[]}\'')).toThrow(
        CurlEndpointBlockedError
      );
      expect(() => parseCurlText('curl -X POST http://169.254.169.254/latest/meta-data -d \'{"model":"m","messages":[]}\'')).toThrow(
        CurlEndpointBlockedError
      );
      expect(() => parseCurlText('curl -X POST http://[::1]/chat/completions -d \'{"model":"m","messages":[]}\'')).toThrow(
        CurlEndpointBlockedError
      );
    });

    it('allows public HTTPS endpoint', () => {
      const tpl = parseCurlText('curl -X POST https://api.openai.com/v1/chat/completions -d \'{"model":"m","messages":[]}\'');
      expect(tpl.url).toBe('https://api.openai.com/v1/chat/completions');
    });
  });

  describe('isBlockedEndpoint', () => {
    it('blocks private / loopback / link-local / metadata IPs and localhost', () => {
      expect(isBlockedEndpoint('http://127.0.0.1/x')).toBe(true);
      expect(isBlockedEndpoint('http://10.0.0.5/x')).toBe(true);
      expect(isBlockedEndpoint('http://192.168.1.1/x')).toBe(true);
      expect(isBlockedEndpoint('http://172.16.0.1/x')).toBe(true);
      expect(isBlockedEndpoint('http://169.254.169.254/latest')).toBe(true);
      expect(isBlockedEndpoint('http://localhost:3000/x')).toBe(true);
      expect(isBlockedEndpoint('http://[::1]/x')).toBe(true);
      expect(isBlockedEndpoint('file:///etc/passwd')).toBe(true);
    });

    it('allows public HTTPS', () => {
      expect(isBlockedEndpoint('https://api.openai.com/v1/chat/completions')).toBe(false);
    });
  });

  describe('buildConnectionSummary', () => {
    it('builds a masked summary without credentials', () => {
      const tpl = parseCurlText(VALID_CURL);
      const summary = buildConnectionSummary(tpl);
      expect(summary.method).toBe('POST');
      expect(summary.host).toBe('api.openai.com');
      expect(summary.path).toBe('/v1/chat/completions');
      expect(summary.headers).toContain('authorization');
      expect(summary.headers).not.toContain('Bearer sk-123');
      expect(summary.body_fields).toContain('model');
      expect(summary.body_fields).toContain('messages');
      expect(summary.model).toBe('gpt-4o-mini');
      expect(summary.auth).toBe('bearer');
      expect(summary.has_credential).toBe(true);
    });
  });
});
