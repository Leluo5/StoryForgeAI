import { describe, it, expect } from 'vitest';
import {
  computeSelectionHash,
  computeIdempotencyKey,
  validateSelection,
  SELECTION_ERROR,
  SELECTION_MAX_CHARS,
  tryAcquireSelectionRateLimit
} from './selection-task.service';

// 两段落文本正文：每段 nodeSize = 5 + 2 = 7，doc 总尺寸 14，最大合法位置 = 13
// （与 ProseMirror doc.content.size - 1 一致；含块边界）
const document = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: '春天来了。' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '太阳升起。' }] }
  ]
};

function makeInput(overrides: Record<string, unknown> = {}) {
  return {
    work_id: '00000000-0000-4000-8000-000000000001',
    chapter_id: '11111111-1111-4111-8111-111111111111',
    mode: 'rewrite',
    from: 1,
    to: 6,
    selection_text: '春天来了。',
    base_version: 3,
    candidates: 1,
    client_request_id: '22222222-2222-4222-8222-222222222222',
    ...overrides
  } as never;
}

/** 断言抛出的业务错误码（businessError 生成的 HttpException 携带 { message: code, code, ... }） */
async function expectSelectionCode(promise: () => unknown, code: string, status = 422): Promise<void> {
  let thrown: { status: number; response: Record<string, unknown> } | null = null;
  try {
    promise();
  } catch (error) {
    thrown = error as { status: number; response: Record<string, unknown> };
  }
  expect(thrown, `期望抛出 ${code}`).not.toBeNull();
  expect(thrown?.status).toBe(status);
  expect(thrown?.response.code).toBe(code);
}

describe('选区哈希与幂等键', () => {
  it('选区哈希为 sha256 十六进制且稳定', () => {
    const hash = computeSelectionHash('春天来了。');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(computeSelectionHash('春天来了。')).toBe(hash);
  });

  it('不同选区原文得到不同哈希', () => {
    expect(computeSelectionHash('春天来了。')).not.toBe(computeSelectionHash('春天来了。 '));
  });

  it('幂等键按设计公式拼接且稳定（重试幂等）', () => {
    const params = {
      chapterId: '11111111-1111-4111-8111-111111111111',
      baseVersion: 3,
      from: 1,
      to: 6,
      mode: 'rewrite' as const,
      tone: undefined,
      ratio: undefined,
      candidates: 2,
      selectionHash: computeSelectionHash('春天来了。')
    };
    const key = computeIdempotencyKey(params);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(computeIdempotencyKey(params)).toBe(key);
  });

  it('幂等键区分 mode/tone/ratio/base_version/选区范围', () => {
    const base = {
      chapterId: '11111111-1111-4111-8111-111111111111',
      baseVersion: 3,
      from: 1,
      to: 6,
      mode: 'rewrite' as const,
      tone: undefined,
      ratio: undefined,
      candidates: 1,
      selectionHash: computeSelectionHash('春天来了。')
    };
    expect(computeIdempotencyKey({ ...base, mode: 'polish' as const })).not.toBe(
      computeIdempotencyKey(base)
    );
    expect(computeIdempotencyKey({ ...base, tone: 'concise' as const })).not.toBe(
      computeIdempotencyKey(base)
    );
    expect(computeIdempotencyKey({ ...base, ratio: 1.5 })).not.toBe(computeIdempotencyKey(base));
    expect(computeIdempotencyKey({ ...base, baseVersion: 4 })).not.toBe(computeIdempotencyKey(base));
    expect(computeIdempotencyKey({ ...base, from: 0, to: 5 })).not.toBe(computeIdempotencyKey(base));
  });
});

describe('mode 与选区匹配校验（422）', () => {
  it('润色类 mode 缺选区 → MODE_SELECTION_MISMATCH', async () => {
    await expectSelectionCode(() =>
      validateSelection(makeInput({ mode: 'polish', selection_text: '' }), document)
    , SELECTION_ERROR.MODE_SELECTION_MISMATCH);
  });

  it('扩写/缩写/改写缺选区 → MODE_SELECTION_MISMATCH', async () => {
    for (const mode of ['expand', 'condense', 'rewrite'] as const) {
      await expectSelectionCode(() =>
        validateSelection(makeInput({ mode, selection_text: '   ' }), document)
      , SELECTION_ERROR.MODE_SELECTION_MISMATCH);
    }
  });

  it('续写带选区 → MODE_SELECTION_MISMATCH', async () => {
    await expectSelectionCode(() =>
      validateSelection(makeInput({ mode: 'continue', from: 0, to: 3, selection_text: '春天来' }), document)
    , SELECTION_ERROR.MODE_SELECTION_MISMATCH);
  });

  it('from > to → INVALID_RANGE', async () => {
    await expectSelectionCode(() => validateSelection(makeInput({ from: 8, to: 3 }), document), SELECTION_ERROR.INVALID_RANGE);
  });

  it('to 越界 → INVALID_RANGE（按权威正文长度判定）', async () => {
    await expectSelectionCode(() => validateSelection(makeInput({ from: 1, to: 999 }), document), SELECTION_ERROR.INVALID_RANGE);
  });

  it('跨段全选（PM 末尾位置 13）合法，超出 1 位才拒绝（T29 回归）', async () => {
    const crossText = '春天来了。\n太阳升起。';
    expect(() => validateSelection(makeInput({ from: 1, to: 13, selection_text: crossText }), document)).not.toThrow();
    await expectSelectionCode(
      () => validateSelection(makeInput({ from: 1, to: 14, selection_text: crossText }), document),
      SELECTION_ERROR.INVALID_RANGE
    );
  });

  it('selection_text 与权威正文不一致 → SELECTION_TEXT_MISMATCH（T18）', async () => {
    await expectSelectionCode(
      () => validateSelection(makeInput({ selection_text: '伪造的选区' }), document),
      SELECTION_ERROR.SELECTION_TEXT_MISMATCH
    );
  });

  it('选区超长 → SELECTION_TOO_LONG（上限 4000）', async () => {
    const longText = '春'.repeat(SELECTION_MAX_CHARS + 1);
    await expectSelectionCode(() =>
      validateSelection(makeInput({ from: 0, to: 0, selection_text: longText }), document)
    , SELECTION_ERROR.SELECTION_TOO_LONG);
  });

  it('W28 P1：作者上限 6000 时 4500 字放行（不再判 SELECTION_TOO_LONG，落到文本一致性校验）', async () => {
    const longText = '春'.repeat(4500);
    await expectSelectionCode(() =>
      validateSelection(makeInput({ from: 0, to: 0, selection_text: longText }), document, {
        maxChars: 6000,
        maxCandidates: 5
      })
    , SELECTION_ERROR.SELECTION_TEXT_MISMATCH);
  });

  it('合法改写请求通过校验，返回服务端重算哈希与选区长度', () => {
    const result = validateSelection(makeInput({ mode: 'rewrite', from: 1, to: 6 }), document);
    expect(result.length).toBe(5);
    expect(result.selectionHash).toBe(computeSelectionHash('春天来了。'));
  });

  it('续写无选区通过校验（插入点语义，长度为 0）', () => {
    const result = validateSelection(makeInput({ mode: 'continue', from: 6, to: 6, selection_text: '' }), document);
    expect(result.length).toBe(0);
  });
});

describe('Redis 限流降级路径', () => {
  it('未注入 Redis 客户端 → 降级放行', async () => {
    expect(await tryAcquireSelectionRateLimit(null, 'author-1')).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  it('Redis 连接失败 → 降级放行（可用性优先，不阻塞正文创作）', async () => {
    const failing = {
      connect: () => Promise.reject(new Error('ECONNREFUSED 127.0.0.1:6380')),
      incr: () => Promise.reject(new Error('ECONNREFUSED')),
      expire: async () => 1,
      ttl: async () => -2
    } as never;
    expect(await tryAcquireSelectionRateLimit(failing, 'author-1')).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  it('命令异常 → 降级放行且 retry_after 为 0', async () => {
    const failing = {
      connect: () => Promise.resolve(),
      incr: () => Promise.reject(new Error('command timeout')),
      expire: async () => 1,
      ttl: async () => -2
    } as never;
    expect(await tryAcquireSelectionRateLimit(failing, 'author-1')).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });

  it('窗口内超限 → 拒绝并给出冷却秒数', async () => {
    const client = {
      connect: () => Promise.resolve(),
      incr: async () => 11, // 第 11 次 > 上限 10
      expire: async () => 1,
      ttl: async () => 42
    } as never;
    const result = await tryAcquireSelectionRateLimit(client, 'author-1');
    expect(result.allowed).toBe(false);
    expect(result.retryAfterSeconds).toBe(42);
  });

  it('窗口内未超限 → 放行', async () => {
    const client = {
      connect: () => Promise.resolve(),
      incr: async () => 5,
      expire: async () => 1,
      ttl: async () => 60
    } as never;
    expect(await tryAcquireSelectionRateLimit(client, 'author-1')).toEqual({ allowed: true, retryAfterSeconds: 0 });
  });
});
