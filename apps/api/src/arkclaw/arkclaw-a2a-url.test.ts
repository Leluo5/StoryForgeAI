import { describe, expect, it } from 'vitest';
import { parsePublicHttpUrl } from './arkclaw-a2a-url';

// ArkClaw A2A 端点 URL 校验（安全约束）：仅 http / https；拒绝 localhost、环回、私有与保留地址。

describe('parsePublicHttpUrl', () => {
  it('https 公网地址放行并返回 URL 对象', () => {
    const url = parsePublicHttpUrl('https://arkclaw.example.com/a2a/jsonrpc');
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toBe('arkclaw.example.com');
  });

  it.each([
    'http://arkclaw.example.com/a2a',
    'https://arkclaw.invalid/a2a/jsonrpc?apikey=x'
  ])('http 与保留 TLD（.invalid 不解析，无内网风险）放行：%s', (good) => {
    expect(() => parsePublicHttpUrl(good)).not.toThrow();
  });

  it.each([
    'ftp://arkclaw.example.com/a2a',
    'http://localhost:9000/a2a',
    'https://api.localhost/a2a',
    'http://127.0.0.1:9000/a2a',
    'http://10.1.2.3/a2a',
    'http://172.16.0.9/a2a',
    'http://192.168.1.1/a2a',
    'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0/a2a',
    'http://100.64.1.1/a2a',
    'http://[::1]/a2a',
    'http://[fe80::1]/a2a',
    'http://[fc00::1]/a2a',
    'http://[::ffff:192.168.1.1]/a2a',
    'https://user:pass@arkclaw.example.com/a2a'
  ])('拒绝 %s', (bad) => {
    expect(() => parsePublicHttpUrl(bad)).toThrow();
  });
});
