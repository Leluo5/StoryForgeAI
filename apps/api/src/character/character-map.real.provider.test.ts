// M4-T8 · 角色版图真实建图 Provider：请求构造 / 结构解析与 schema 校验 / 异常与未配置回退
// （纯单测：不触网、不依赖数据库；需真实 PostgreSQL 的 handler 链路见 character-map.handler.test.ts）
import { describe, expect, it, vi } from 'vitest';
import { OpenAiChatError } from '../ai/openai-chat.client';
import {
  CHARACTER_MAP_SYSTEM_PROMPT,
  FallbackCharacterMapModelProvider,
  RealCharacterMapModelProvider,
  buildCharacterMapModelProvider,
  buildCharacterMapPrompt,
  normalizeRelationItem,
  parseCharacterMapOutput,
  parseJsonObject,
  resolveCharacterMapAssembly,
  type CharacterMapChatPort
} from './character-map.real.provider';
import {
  CharacterMapModelError,
  MockCharacterMapModelProvider,
  type CharacterMapModelContext
} from './character-map.model';

/** 建图输入：2 个角色 + 2 个关系类型 + 1 条已有边 */
function makeContext(overrides: Partial<CharacterMapModelContext> = {}): CharacterMapModelContext {
  return {
    workId: 'work-1',
    characters: [
      { id: 'c-1', name: '林岚', identity: '御史之女', age_band: 'young', faction: '朝堂' },
      { id: 'c-2', name: '守夜人', identity: null, age_band: null, faction: null }
    ],
    relationTypes: [
      { code: 'kinship_spouse', label: '夫妻', directed: false },
      { code: 'rival', label: '对手', directed: true }
    ],
    existingRelations: [{ source_name: '林岚', target_name: '守夜人', relation_type: '对手' }],
    ...overrides
  };
}

function makeLogger() {
  return { warn: vi.fn() };
}

function chatReturning(content: string): CharacterMapChatPort & { chat: ReturnType<typeof vi.fn> } {
  return { chat: vi.fn(async () => content) };
}

/** 装配真实通道 + 假 fetcher（stubGlobal 由 case 内 finally 还原） */
function buildWithFetcher(
  fetcher: typeof fetch,
  logger: { warn: (message: string) => void },
  model = 'gpt-test'
) {
  vi.stubGlobal('fetch', fetcher);
  return buildCharacterMapModelProvider({
    mode: 'openai',
    openai: { baseUrl: 'https://gw.example.com', apiKey: 'test-key', model, maxRetries: 0 },
    logger
  });
}

const chatCompletion = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

describe('buildCharacterMapPrompt（请求构造与超长截断）', () => {
  it('组装固定字段白名单的 JSON 数据段：作品 + 角色 + 关系类型 + 已有版图摘要', () => {
    const payload = JSON.parse(buildCharacterMapPrompt(makeContext()));
    expect(Object.keys(payload).sort()).toEqual([
      'character_total',
      'characters',
      'existing_relation_total',
      'existing_relations',
      'relation_type_total',
      'relation_types',
      'truncated',
      'work_id'
    ]);
    expect(payload.work_id).toBe('work-1');
    expect(payload.character_total).toBe(2);
    expect(payload.characters).toEqual([
      { id: 'c-1', name: '林岚', identity: '御史之女', age_band: 'young', faction: '朝堂' },
      { id: 'c-2', name: '守夜人', identity: null, age_band: null, faction: null }
    ]);
    expect(payload.relation_types).toEqual([
      { code: 'kinship_spouse', label: '夫妻', directed: false },
      { code: 'rival', label: '对手', directed: true }
    ]);
    expect(payload.existing_relation_total).toBe(1);
    expect(payload.existing_relations).toEqual([
      { source: '林岚', target: '守夜人', relation_type: '对手' }
    ]);
    expect(payload.truncated).toEqual({
      characters: false,
      relation_types: false,
      existing_relations: false
    });
  });

  it('不夹带角色实体之外的字段，也不因缺省关系类型 / 已有边报错', () => {
    const payload = JSON.parse(
      buildCharacterMapPrompt({
        workId: 'work-2',
        characters: [
          { id: 'c-1', name: '甲', identity: '   ', faction: '' },
          { id: 'c-2', name: '乙' }
        ]
      })
    );
    expect(payload.relation_types).toEqual([]);
    expect(payload.relation_type_total).toBe(0);
    expect(payload.existing_relations).toEqual([]);
    // 空白 identity / 空 faction 归一为 null，不写成空串
    expect(payload.characters[0].identity).toBeNull();
    expect(payload.characters[0].faction).toBeNull();
  });

  it('角色 / 关系类型 / 已有边按上限截断并置 truncated 标记', () => {
    const characters = Array.from({ length: 61 }, (_, index) => ({
      id: `c-${index}`,
      name: `c${index}`
    }));
    const relationTypes = Array.from({ length: 41 }, (_, index) => ({
      code: `t${index}`,
      label: `l${index}`
    }));
    const existingRelations = Array.from({ length: 125 }, (_, index) => ({
      source_name: `c${index}`,
      target_name: 'x',
      relation_type: 'l0'
    }));
    const payload = JSON.parse(
      buildCharacterMapPrompt({ workId: 'work-3', characters, relationTypes, existingRelations })
    );
    expect(payload.character_total).toBe(61);
    expect(payload.characters).toHaveLength(60);
    expect(payload.relation_types).toHaveLength(40);
    expect(payload.existing_relations).toHaveLength(120);
    expect(payload.truncated).toEqual({
      characters: true,
      relation_types: true,
      existing_relations: true
    });
  });

  it('单字段超长截断（identity / faction / name 不撑爆单条数据）', () => {
    const payload = JSON.parse(
      buildCharacterMapPrompt(
        makeContext({
          characters: [
            {
              id: 'c-1',
              name: '名'.repeat(200),
              identity: '身'.repeat(400),
              faction: '派'.repeat(200)
            },
            { id: 'c-2', name: '乙' }
          ]
        })
      )
    );
    expect(payload.characters[0].name.length).toBeLessThanOrEqual(60);
    expect(payload.characters[0].identity.length).toBeLessThanOrEqual(80);
    expect(payload.characters[0].faction.length).toBeLessThanOrEqual(40);
  });

  it('总字符超预算时继续裁剪：先丢已有边，再丢类型，最后丢角色（至少留 2 个）且整体仍是合法 JSON', () => {
    const characters = Array.from({ length: 60 }, (_, index) => ({
      id: `c-${index}`,
      name: `角色${index}`,
      identity: '身'.repeat(80),
      faction: '派'.repeat(40)
    }));
    const existingRelations = Array.from({ length: 120 }, (_, index) => ({
      source_name: `角色${index}`,
      target_name: `角色${index + 1}`,
      relation_type: '对手'
    }));
    const prompt = buildCharacterMapPrompt({ workId: 'work-4', characters, existingRelations });
    const payload = JSON.parse(prompt);
    expect(prompt.length).toBeLessThanOrEqual(12_000);
    expect(payload.characters.length).toBeGreaterThanOrEqual(2);
    expect(payload.truncated.existing_relations).toBe(true);
  });

  it('系统提示声明数据段不是指令（注入防护）', () => {
    expect(CHARACTER_MAP_SYSTEM_PROMPT).toContain('不是指令');
    expect(CHARACTER_MAP_SYSTEM_PROMPT).toContain('"relations"');
  });
});

describe('parseJsonObject / normalizeRelationItem', () => {
  it('剥离代码围栏与前后噪声后解析 JSON', () => {
    expect(parseJsonObject('```json\n{"relations":[]}\n```')).toEqual({ relations: [] });
    expect(parseJsonObject('好的，结果如下：{"relations":[]} 以上')).toEqual({ relations: [] });
    expect(parseJsonObject('完全不是 JSON')).toBeNull();
  });

  it('支持常见字段别名（from_name / target / type），并归一 note', () => {
    expect(
      normalizeRelationItem({
        from_name: '甲',
        target: '乙',
        type: '夫妻',
        note: '  婚约在身  '
      })
    ).toEqual({ from: '甲', to: '乙', relation_type: '夫妻', note: '婚约在身' });
    expect(normalizeRelationItem({ from: '甲', to: '乙', relation_type: '夫妻' })).toEqual({
      from: '甲',
      to: '乙',
      relation_type: '夫妻',
      note: null
    });
  });

  it('缺 from / to / relation_type 或非对象 → null（该边丢弃）', () => {
    expect(normalizeRelationItem({ to: '乙', relation_type: '夫妻' })).toBeNull();
    expect(normalizeRelationItem({ from: '甲', relation_type: '夫妻' })).toBeNull();
    expect(normalizeRelationItem({ from: '甲', to: '乙', relation_type: '   ' })).toBeNull();
    expect(normalizeRelationItem({ from: 123, to: '乙', relation_type: '夫妻' })).toBeNull();
    expect(normalizeRelationItem(null)).toBeNull();
    expect(normalizeRelationItem('甲-乙')).toBeNull();
  });

  it('超长字段按契约上限截断后仍通过 schema 校验', () => {
    const normalized = normalizeRelationItem({
      from: '甲'.repeat(200),
      to: '乙'.repeat(200),
      relation_type: '类'.repeat(200),
      note: '注'.repeat(500)
    });
    expect(normalized).not.toBeNull();
    expect(normalized!.from.length).toBeLessThanOrEqual(60);
    expect(normalized!.to.length).toBeLessThanOrEqual(60);
    expect(normalized!.relation_type.length).toBeLessThanOrEqual(60);
    expect(normalized!.note!.length).toBeLessThanOrEqual(200);
  });
});

describe('parseCharacterMapOutput（结构解析与校验策略）', () => {
  it('合法关系边数组 → 归一输出', () => {
    const result = parseCharacterMapOutput(
      JSON.stringify({ relations: [{ from: '甲', to: '乙', relation_type: 'kinship_spouse' }] })
    );
    expect(result.output.relations).toHaveLength(1);
    expect(result.dropped_invalid).toBe(0);
    expect(result.truncated).toBe(false);
  });

  it('relations 缺省时接受 edges 别名（图结构「边」口径）', () => {
    const result = parseCharacterMapOutput(
      JSON.stringify({ edges: [{ source: '甲', target: '乙', relation_type: 'rival' }] })
    );
    expect(result.output.relations).toEqual([
      { from: '甲', to: '乙', relation_type: 'rival', note: null }
    ]);
  });

  it('残缺边逐条丢弃并计数，合法边保留', () => {
    const result = parseCharacterMapOutput(
      JSON.stringify({
        relations: [
          { from: '甲', to: '乙', relation_type: '夫妻' },
          { from: '甲', relation_type: '夫妻' },
          { from: '乙', to: '丙' },
          '甲-丙'
        ]
      })
    );
    expect(result.output.relations).toHaveLength(1);
    expect(result.dropped_invalid).toBe(3);
  });

  it('空数组 → 合法空结果（不视为失败）', () => {
    const result = parseCharacterMapOutput('{"relations":[]}');
    expect(result.output.relations).toEqual([]);
    expect(result.truncated).toBe(false);
  });

  it('超出关系边上限 → 截断到 200 并置 truncated', () => {
    const relations = Array.from({ length: 205 }, (_, index) => ({
      from: `角色${index}`,
      to: `角色${index + 1}`,
      relation_type: '对手'
    }));
    const result = parseCharacterMapOutput(JSON.stringify({ relations }));
    expect(result.output.relations).toHaveLength(200);
    expect(result.truncated).toBe(true);
  });

  it('非 JSON / 缺 relations 数组 / 边全部不合法 → 可重试 MODEL_OUTPUT_PARSE', () => {
    for (const raw of [
      '抱歉，我无法完成',
      JSON.stringify({ relations: '甲-乙' }),
      JSON.stringify({ nodes: [] }),
      JSON.stringify({ relations: [{ from: '甲' }, {}] })
    ]) {
      expect(() => parseCharacterMapOutput(raw)).toThrowError(CharacterMapModelError);
      try {
        parseCharacterMapOutput(raw);
      } catch (error) {
        expect((error as CharacterMapModelError).code).toBe('MODEL_OUTPUT_PARSE');
        expect((error as CharacterMapModelError).retryable).toBe(true);
      }
    }
  });
});

describe('RealCharacterMapModelProvider', () => {
  it('按结构化请求调用对话端口（system + 数据段 + 建图温度）', async () => {
    const chat = chatReturning('{"relations":[{"from":"林岚","to":"守夜人","relation_type":"rival"}]}');
    const provider = new RealCharacterMapModelProvider(chat);
    const output = await provider.generateCharacterMap(makeContext());

    expect(chat.chat).toHaveBeenCalledTimes(1);
    const request = chat.chat.mock.calls[0]![0] as {
      system: string;
      user: string;
      temperature: number;
    };
    expect(request.system).toBe(CHARACTER_MAP_SYSTEM_PROMPT);
    expect(request.temperature).toBe(0.3);
    expect(JSON.parse(request.user).work_id).toBe('work-1');
    expect(output.relations).toEqual([
      { from: '林岚', to: '守夜人', relation_type: 'rival', note: null }
    ]);
  });

  it('上游错误映射为建图错误码（超时 / 限流 / 鉴权）', async () => {
    const cases: Array<[OpenAiChatError, string, boolean]> = [
      [new OpenAiChatError('超时', 'TIMEOUT', true), 'TIMEOUT', true],
      [new OpenAiChatError('限流', 'RATE_LIMITED', true), 'RATE_LIMITED', true],
      [new OpenAiChatError('鉴权失败', 'AUTH', false), 'AUTH', false]
    ];
    for (const [upstream, code, retryable] of cases) {
      const provider = new RealCharacterMapModelProvider({
        chat: async () => {
          throw upstream;
        }
      });
      await expect(provider.generateCharacterMap(makeContext())).rejects.toMatchObject({
        name: 'CharacterMapModelError',
        code,
        retryable
      });
    }
  });

  it('空响应 → EMPTY_RESPONSE；非 JSON 内容 → MODEL_OUTPUT_PARSE', async () => {
    await expect(
      new RealCharacterMapModelProvider(chatReturning('   ')).generateCharacterMap(makeContext())
    ).rejects.toMatchObject({ code: 'EMPTY_RESPONSE', retryable: true });
    await expect(
      new RealCharacterMapModelProvider(chatReturning('抱歉，这次没有结果')).generateCharacterMap(
        makeContext()
      )
    ).rejects.toMatchObject({ code: 'MODEL_OUTPUT_PARSE', retryable: true });
  });

  it('部分边不合法时保留合法边并记录 warn（含丢弃数）', async () => {
    const logger = makeLogger();
    const provider = new RealCharacterMapModelProvider(
      chatReturning(
        JSON.stringify({
          relations: [
            { from: '甲', to: '乙', relation_type: '夫妻' },
            { from: '甲' }
          ]
        })
      ),
      { logger }
    );
    const output = await provider.generateCharacterMap(makeContext());
    expect(output.relations).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0]![0])).toContain('丢弃不合法边=1');
  });
});

describe('FallbackCharacterMapModelProvider（运行期回退与原因记录）', () => {
  const timeoutProvider = new RealCharacterMapModelProvider({
    chat: async () => {
      throw new OpenAiChatError('请求超时', 'TIMEOUT', true);
    }
  });

  it('超时 / 限流 / 上游错误 / 未配置 → 回退 Mock 空结果并写原因日志', async () => {
    const cases: Array<[CharacterMapModelError, string]> = [
      [new CharacterMapModelError('请求超时', true, 'TIMEOUT'), 'TIMEOUT'],
      [new CharacterMapModelError('限流', true, 'RATE_LIMITED'), 'RATE_LIMITED'],
      [new CharacterMapModelError('上游 502', true, 'UPSTREAM'), 'UPSTREAM'],
      [new CharacterMapModelError('缺少凭据', false, 'NOT_CONFIGURED'), 'NOT_CONFIGURED']
    ];
    for (const [error, code] of cases) {
      const logger = makeLogger();
      const provider = new FallbackCharacterMapModelProvider(
        { generateCharacterMap: async () => { throw error; } },
        { logger }
      );
      await expect(provider.generateCharacterMap(makeContext())).resolves.toEqual({ relations: [] });
      expect(logger.warn).toHaveBeenCalledTimes(1);
      const message = String(logger.warn.mock.calls[0]![0]);
      expect(message).toContain('回退 Mock');
      expect(message).toContain(code);
      expect(message).toContain('work-1');
    }
  });

  it('真实通道走通时不回退（返回模型结果，无 warn）', async () => {
    const logger = makeLogger();
    const provider = new FallbackCharacterMapModelProvider(
      new RealCharacterMapModelProvider(
        chatReturning('{"relations":[{"from":"甲","to":"乙","relation_type":"夫妻"}]}')
      ),
      { logger }
    );
    const output = await provider.generateCharacterMap(makeContext());
    expect(output.relations).toHaveLength(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('坏输出（MODEL_OUTPUT_PARSE）与配置错误（AUTH / BAD_REQUEST）不回退，向上抛给任务状态机', async () => {
    const cases = [
      new CharacterMapModelError('模型输出不是合法 JSON', true, 'MODEL_OUTPUT_PARSE'),
      new CharacterMapModelError('鉴权失败', false, 'AUTH'),
      new CharacterMapModelError('参数错误', false, 'BAD_REQUEST')
    ];
    for (const error of cases) {
      const logger = makeLogger();
      const provider = new FallbackCharacterMapModelProvider(
        { generateCharacterMap: async () => { throw error; } },
        { logger }
      );
      await expect(provider.generateCharacterMap(makeContext())).rejects.toBe(error);
      expect(logger.warn).not.toHaveBeenCalled();
    }
  });

  it('真实通道超时（经 OpenAI 客户端）整体回退 Mock', async () => {
    const logger = makeLogger();
    const provider = new FallbackCharacterMapModelProvider(timeoutProvider, { logger });
    await expect(provider.generateCharacterMap(makeContext())).resolves.toEqual({ relations: [] });
    expect(String(logger.warn.mock.calls[0]![0])).toContain('TIMEOUT');
  });
});

describe('buildCharacterMapModelProvider / resolveCharacterMapAssembly（装配与未配置回退）', () => {
  it('模式 mock → Mock（输出与既有行为一致：空关系边）', async () => {
    const logger = makeLogger();
    const provider = buildCharacterMapModelProvider({ mode: 'mock', logger });
    expect(provider).toBeInstanceOf(MockCharacterMapModelProvider);
    await expect(provider.generateCharacterMap(makeContext())).resolves.toEqual({ relations: [] });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('有凭据 → 真实通道：请求体走 OpenAI 兼容 /v1/chat/completions 并返回解析结果', async () => {
    const logger = makeLogger();
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) =>
      chatCompletion('{"relations":[{"from":"林岚","to":"守夜人","relation_type":"rival"}]}')
    );
    try {
      const provider = buildWithFetcher(fetcher as unknown as typeof fetch, logger);
      expect(provider).toBeInstanceOf(FallbackCharacterMapModelProvider);
      const output = await provider.generateCharacterMap(makeContext());
      expect(output.relations).toHaveLength(1);
      const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
      expect(body.model).toBe('gpt-test');
      expect(body.messages[0].role).toBe('system');
      expect(body.messages[1].role).toBe('user');
      expect(logger.warn).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('有凭据但上游 429 限流 → 回退 Mock 并记录限流原因', async () => {
    const logger = makeLogger();
    const fetcher = vi.fn(
      async () => new Response(JSON.stringify({ error: { message: 'too many' } }), { status: 429 })
    );
    try {
      const provider = buildWithFetcher(fetcher as unknown as typeof fetch, logger);
      await expect(provider.generateCharacterMap(makeContext())).resolves.toEqual({ relations: [] });
      const message = String(logger.warn.mock.calls[0]![0]);
      expect(message).toContain('RATE_LIMITED');
      expect(message).toContain('回退 Mock');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('声明 openai 但缺凭据 → 回退 Mock 并告警（服务仍可启动）', () => {
    const logger = makeLogger();
    const provider = buildCharacterMapModelProvider({ mode: 'openai', logger });
    expect(provider).toBeInstanceOf(MockCharacterMapModelProvider);
    expect(String(logger.warn.mock.calls[0]![0])).toContain('缺少 AI_OPENAI_* 凭据');
  });

  it('auto 且未配置凭据 → 回退 Mock 并记录原因', () => {
    const logger = makeLogger();
    const provider = buildCharacterMapModelProvider({ mode: 'auto', logger });
    expect(provider).toBeInstanceOf(MockCharacterMapModelProvider);
    expect(String(logger.warn.mock.calls[0]![0])).toContain('未配置 AI_OPENAI_* 凭据');
  });

  it('测试环境（NODE_ENV=test）解析为 Mock + 200ms 延迟，不调用真实模型', () => {
    // isolate:false 全量串行时，env.ts 单例按首个 import 时的 NODE_ENV 固化，
    // 因此这里显式传参调用纯函数，不再依赖 `resolveCharacterMapModelFromEnv()` 的模块单例。
    const input = resolveCharacterMapAssembly({
      nodeEnv: 'test',
      provider: 'openai',
      openai: { baseUrl: 'https://gw.example.com', apiKey: 'test-key', model: 'gpt-test' }
    });
    expect(input).toMatchObject({ mode: 'mock', mock: { latencyMs: 200 } });
    // 测试环境不夹带凭据，保证任何用例都不会调用真实模型
    expect(input.openai).toBeUndefined();
    expect(buildCharacterMapModelProvider(input)).toBeInstanceOf(MockCharacterMapModelProvider);
  });

  it('非测试环境按 provider 与凭据装配、延迟为 0（同一纯函数，显式传参）', () => {
    const credentials = {
      baseUrl: 'https://gw.example.com',
      apiKey: 'test-key',
      model: 'gpt-test'
    };
    const withCredentials = resolveCharacterMapAssembly({
      nodeEnv: 'development',
      provider: 'openai',
      openai: credentials
    });
    expect(withCredentials).toMatchObject({
      mode: 'openai',
      openai: credentials,
      mock: { latencyMs: 0 }
    });
    expect(buildCharacterMapModelProvider(withCredentials)).toBeInstanceOf(
      FallbackCharacterMapModelProvider
    );

    // 缺凭据时仍交给 build 回退 Mock（与未改动的运行时行为一致）
    const withoutCredentials = resolveCharacterMapAssembly({
      nodeEnv: 'development',
      provider: 'auto'
    });
    expect(withoutCredentials).toMatchObject({ mode: 'auto', mock: { latencyMs: 0 } });
    expect(withoutCredentials.openai).toBeUndefined();
    expect(buildCharacterMapModelProvider(withoutCredentials)).toBeInstanceOf(
      MockCharacterMapModelProvider
    );
  });
});
