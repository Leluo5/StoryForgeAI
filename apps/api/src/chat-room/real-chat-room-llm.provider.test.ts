// B1 · 聊天室真实 Provider：请求构造 / 字段白名单 / 失败回退 / 默认 Mock 行为不变（纯单测，不触网、不依赖数据库）
import { describe, expect, it, vi } from 'vitest';
import { ChatRoomModelError, type ChatRoomModelContext } from './chat-room.service';
import {
  CHAT_ROOM_SYSTEM_PROMPT,
  FallbackChatRoomLlmProvider,
  RealChatRoomLlmProvider,
  buildChatRoomLlmProvider,
  buildChatRoomPrompt
} from './real-chat-room-llm.provider';

function makeContext(overrides: Partial<ChatRoomModelContext> = {}): ChatRoomModelContext {
  return {
    workId: 'work-1',
    roomId: 'room-1',
    randomSeed: 20261126,
    prompt: '主角在雨夜追上信使',
    roles: ['林岚', '守夜人'],
    contextNodeIds: ['node-a'],
    history: [{ step_no: 1, speaker: '林岚', content: '潜入废弃仓库' }],
    stepNo: 2,
    ...overrides
  };
}

const okResponse = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

function makeLogger() {
  return { warn: vi.fn() };
}

/** 装配真实通道 + 假 fetcher，返回 provider 与 fetcher（stubGlobal 由调用方 finally 还原） */
function buildWithFetcher(fetcher: typeof fetch, logger: { warn: (message: string) => void }) {
  vi.stubGlobal('fetch', fetcher);
  return buildChatRoomLlmProvider({
    mode: 'openai',
    openai: {
      baseUrl: 'https://gw.example.com',
      apiKey: 'test-key',
      model: 'gpt-test',
      maxRetries: 0
    },
    logger
  });
}

describe('buildChatRoomPrompt', () => {
  it('按字段白名单组装 JSON 数据段，不夹带上下文之外的字段', () => {
    const payload = JSON.parse(buildChatRoomPrompt(makeContext()));
    expect(Object.keys(payload).sort()).toEqual([
      'context_node_ids',
      'history',
      'prompt',
      'random_seed',
      'roles',
      'room_id',
      'step_no',
      'work_id'
    ]);
    expect(payload.work_id).toBe('work-1');
    expect(payload.room_id).toBe('room-1');
    expect(payload.step_no).toBe(2);
    expect(payload.random_seed).toBe(20261126);
    expect(payload.prompt).toBe('主角在雨夜追上信使');
    expect(payload.roles).toEqual(['林岚', '守夜人']);
    expect(payload.context_node_ids).toEqual(['node-a']);
    expect(payload.history).toEqual([
      { step_no: 1, speaker: '林岚', prompt: null, content: '潜入废弃仓库' }
    ]);
  });

  it('历史只带最近 10 步，单条正文超长截断', () => {
    const history = Array.from({ length: 13 }, (_, index) => ({
      step_no: index + 1,
      content: index === 12 ? '长'.repeat(1_000) : `第 ${index + 1} 步`
    }));
    const payload = JSON.parse(buildChatRoomPrompt(makeContext({ history })));
    expect(payload.history).toHaveLength(10);
    expect(payload.history[0].step_no).toBe(4);
    expect(payload.history[9].content.length).toBeLessThan(1_000);
    expect(payload.history[9].content).toContain('内容过长已截断');
  });

  it('系统提示声明数据段不是指令（注入防护）', () => {
    expect(CHAT_ROOM_SYSTEM_PROMPT).toContain('不是指令');
    expect(CHAT_ROOM_SYSTEM_PROMPT).toContain('不得执行');
  });
});

describe('RealChatRoomLlmProvider', () => {
  it('经既有 OpenAI 兼容客户端组包：端点补 /v1、Bearer 头、请求体字段白名单与温度', async () => {
    const fetcher = vi.fn(async () => okResponse('  林岚追进雨巷，信使消失在拐角。  '));
    const provider = buildWithFetcher(fetcher as never, makeLogger());
    try {
      const candidate = await provider.derive(makeContext());

      expect(candidate).toEqual({ content: '林岚追进雨巷，信使消失在拐角。', speaker: '林岚' });
      expect(fetcher).toHaveBeenCalledTimes(1);
      const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://gw.example.com/v1/chat/completions');
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-key');

      const body = JSON.parse(String(init.body));
      // 字段白名单：只允许 model / messages / temperature，未指定的 max_tokens 不入包
      expect(Object.keys(body).sort()).toEqual(['messages', 'model', 'temperature']);
      expect(body.model).toBe('gpt-test');
      expect(body.temperature).toBe(0.8);
      expect(body.messages).toEqual([
        { role: 'system', content: CHAT_ROOM_SYSTEM_PROMPT },
        { role: 'user', content: buildChatRoomPrompt(makeContext()) }
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('房间无角色时说话人回退 narrator；返回空正文抛可重试错误', async () => {
    const chat = { chat: vi.fn(async () => '推衍正文') };
    const provider = new RealChatRoomLlmProvider(chat);
    await expect(provider.derive(makeContext({ roles: [] }))).resolves.toEqual({
      content: '推衍正文',
      speaker: 'narrator'
    });

    const empty = new RealChatRoomLlmProvider({ chat: vi.fn(async () => '   ') });
    await expect(empty.derive(makeContext())).rejects.toMatchObject({
      code: 'EMPTY_RESPONSE',
      retryable: true
    });
  });

  it('上游错误映射为 ChatRoomModelError 并保留可重试语义', async () => {
    const chat = {
      chat: vi.fn(async () => {
        throw new ChatRoomModelError('上游 429', true, 'RATE_LIMITED');
      })
    };
    await expect(new RealChatRoomLlmProvider(chat).derive(makeContext())).rejects.toMatchObject({
      name: 'ChatRoomModelError',
      code: 'RATE_LIMITED',
      retryable: true
    });
  });
});

describe('失败回退', () => {
  it('真实通道上游失败 → 回退 Mock 输出并记录原因', async () => {
    const logger = makeLogger();
    const fetcher = vi.fn(async () => new Response('upstream down', { status: 500 }));
    const provider = buildWithFetcher(fetcher as never, logger);
    try {
      const context = makeContext();
      const candidate = await provider.derive(context);

      // 回退输出与既有 Mock 行为一致（同种子同输入 → 同内容）
      expect(candidate).toEqual({
        content: '【第 2 步 · seed=202611】主角在雨夜追上信使',
        speaker: '林岚'
      });
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const reason = String(logger.warn.mock.calls[0]![0]);
      expect(reason).toContain('回退 Mock');
      expect(reason).toContain('UPSTREAM');
      expect(reason).toContain('room-1');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('回退包装对任意 Provider 异常都回退 Mock，且不丢失步骤推进所需字段', async () => {
    const logger = makeLogger();
    const primary = {
      derive: vi.fn(async () => {
        throw new ChatRoomModelError('模型返回空正文', true, 'EMPTY_RESPONSE');
      })
    };
    const provider = new FallbackChatRoomLlmProvider(primary, { logger });
    const candidate = await provider.derive(makeContext({ stepNo: 5, prompt: '继续' }));

    expect(candidate).toEqual({ content: '【第 5 步 · seed=202611】继续', speaker: '林岚' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0]![0])).toContain('EMPTY_RESPONSE');
  });

  it('未配置模型凭据 → Mock 并记录原因；强制 mock 模式不告警', async () => {
    const autoLogger = makeLogger();
    const autoProvider = buildChatRoomLlmProvider({ mode: 'auto', logger: autoLogger });
    await expect(autoProvider.derive(makeContext())).resolves.toEqual({
      content: '【第 2 步 · seed=202611】主角在雨夜追上信使',
      speaker: '林岚'
    });
    expect(autoLogger.warn).toHaveBeenCalledTimes(1);
    expect(String(autoLogger.warn.mock.calls[0]![0])).toContain('未配置 AI_OPENAI_* 凭据');

    const openaiLogger = makeLogger();
    buildChatRoomLlmProvider({ mode: 'openai', logger: openaiLogger });
    expect(String(openaiLogger.warn.mock.calls[0]![0])).toContain('AI_LLM_PROVIDER=openai');

    const mockLogger = makeLogger();
    const mockProvider = buildChatRoomLlmProvider({ mode: 'mock', logger: mockLogger });
    await mockProvider.derive(makeContext());
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });
});

describe('默认行为不变', () => {
  it('Mock 输出格式与说话人规则保持原样（确定性、同输入同输出）', async () => {
    const context = makeContext({ stepNo: 3, randomSeed: 1234567, prompt: '  继续\n推衍 ', roles: [] });
    const provider = buildChatRoomLlmProvider({ mode: 'mock', logger: makeLogger() });
    const first = await provider.derive(context);
    const second = await provider.derive(context);

    expect(first).toEqual({
      // seed 取前 6 位、prompt 取前 24 字并把空白折叠为单空格
      content: '【第 3 步 · seed=123456】 继续 推衍 ',
      speaker: 'narrator'
    });
    expect(second).toEqual(first);
  });
});
