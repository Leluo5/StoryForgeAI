// B1 · 剧情真实 Provider：提示词输出解析、分支归一、错误映射与装配回退（不触网）
import { describe, expect, it, vi } from 'vitest';
import {
  MockPlotModelProvider,
  PlotModelError,
  type PlotStepContext,
  type PlotTreeContext
} from './plot-model.provider';
import { OpenAiChatError } from '../ai/openai-chat.client';
import {
  PLOT_STEP_SYSTEM_PROMPT,
  RealPlotModelProvider,
  buildPlotModelProvider,
  normalizeBranches,
  parseJsonObject
} from './real-plot-model.provider';

function makeStepContext(overrides: Partial<PlotStepContext> = {}): PlotStepContext {
  return {
    workId: 'work-1',
    sessionId: 'session-1',
    stepNo: 2,
    place: '废弃仓库',
    background: '主角追踪线索到此',
    timeNode: '雨夜',
    premiseNodes: [{ id: 'n1', title: '发现密信', summary: '信中指向仓库' }],
    relatedNodes: [{ id: 'n2', title: '旧敌现身', summary: null }],
    characters: [{ name: '林岚', description: '主角' }],
    characterRefs: [],
    randomEnabled: true,
    randomCharacterEnabled: false,
    history: ['第一步：潜入仓库'],
    ...overrides
  };
}

function makeTreeContext(overrides: Partial<PlotTreeContext> = {}): PlotTreeContext {
  return {
    workId: 'work-1',
    draftId: 'draft-1',
    source: 'outline',
    inputText: '# 第一卷\n\n主角在雨夜发现密信。',
    ...overrides
  };
}

const validStepJson = JSON.stringify({
  content: '林岚推开仓库大门，雨水顺着衣角滴落，她听见黑暗深处传来金属摩擦声。',
  event: { title: '灯突然熄灭', description: '仓库陷入黑暗' },
  new_characters: [{ name: '守夜人', description: '身份不明' }],
  branches: [
    { id: 'branch_a', label: '开灯查看', description: '风险较低' },
    { id: 'branch_b', label: '循声潜行', description: '更接近真相' }
  ]
});

describe('parseJsonObject', () => {
  it('剥离代码围栏并解析', () => {
    const parsed = parseJsonObject('```json\n{"a":1}\n```');
    expect(parsed).toEqual({ a: 1 });
  });

  it('取首个 { 到最后一个 } 容错解析', () => {
    expect(parseJsonObject('前言 {"a":2} 后记')).toEqual({ a: 2 });
  });

  it('非法 JSON 返回 null', () => {
    expect(parseJsonObject('not json')).toBeNull();
  });
});

describe('normalizeBranches', () => {
  it('保留 2–4 个分支并补齐缺失 id', () => {
    const branches = normalizeBranches([
      { label: '追查线索' },
      { id: 'b2', label: '正面冲突' },
      { label: '第三条' },
      { label: '第四条' },
      { label: '第五条会被丢弃' }
    ]);
    expect(branches).toHaveLength(4);
    expect(branches[0]).toMatchObject({ id: 'branch_1', label: '追查线索' });
    expect(branches[1]).toMatchObject({ id: 'b2', label: '正面冲突' });
  });

  it('id 重复时自动去重', () => {
    const branches = normalizeBranches([
      { id: 'same', label: 'A' },
      { id: 'same', label: 'B' }
    ]);
    expect(new Set(branches.map((branch) => branch.id)).size).toBe(2);
  });

  it('不足 2 个分支抛可重试 MODEL_OUTPUT_PARSE', () => {
    expect(() => normalizeBranches([{ label: '只有一个' }])).toThrow(PlotModelError);
    expect(() => normalizeBranches(undefined)).toThrow(PlotModelError);
  });
});

describe('RealPlotModelProvider.generateStep', () => {
  it('解析合法 JSON 为步骤候选', async () => {
    const chat = {
      chat: vi.fn(async (_input: { system: string; user: string; temperature?: number }) => validStepJson)
    };
    const provider = new RealPlotModelProvider(chat);
    const candidate = await provider.generateStep(makeStepContext({ randomCharacterEnabled: true }));

    expect(candidate.content).toContain('林岚推开仓库大门');
    expect(candidate.event).toEqual({ title: '灯突然熄灭', description: '仓库陷入黑暗' });
    expect(candidate.new_characters).toEqual([{ name: '守夜人', description: '身份不明' }]);
    expect(candidate.branches).toHaveLength(2);
    expect(chat.chat).toHaveBeenCalledWith(
      expect.objectContaining({ system: PLOT_STEP_SYSTEM_PROMPT })
    );
    const payload = JSON.parse(String(chat.chat.mock.calls[0]![0].user));
    expect(payload.step_no).toBe(2);
    expect(payload.random_character_enabled).toBe(true);
    expect(payload.history).toEqual(['第一步：潜入仓库']);
  });

  it('event 缺少 title 时归一为 null，new_characters 过滤空名', async () => {
    const provider = new RealPlotModelProvider({
      chat: async () =>
        JSON.stringify({
          content: '推进。',
          event: { title: '  ' },
          new_characters: [{ name: '  ' }, { name: '阿七', description: '线人' }],
          branches: [{ label: 'A' }, { label: 'B' }]
        })
    });
    const candidate = await provider.generateStep(
      makeStepContext({ randomEnabled: true, randomCharacterEnabled: true })
    );
    expect(candidate.event).toBeNull();
    expect(candidate.new_characters).toEqual([{ name: '阿七', description: '线人' }]);
  });

  it('随机开关关闭时，模型多给的 event / new_characters 被清空', async () => {
    const provider = new RealPlotModelProvider({ chat: async () => validStepJson });
    const candidate = await provider.generateStep(
      makeStepContext({ randomEnabled: false, randomCharacterEnabled: false })
    );
    expect(candidate.event).toBeNull();
    expect(candidate.new_characters).toEqual([]);
  });

  it('非法 JSON / 缺少 content / 分支不足 → 可重试 MODEL_OUTPUT_PARSE', async () => {
    for (const output of [
      '不是 JSON',
      JSON.stringify({ content: '', branches: [{ label: 'A' }, { label: 'B' }] }),
      JSON.stringify({ content: '推进。', branches: [{ label: 'A' }] })
    ]) {
      const provider = new RealPlotModelProvider({ chat: async () => output });
      await expect(provider.generateStep(makeStepContext())).rejects.toMatchObject({
        name: 'PlotModelError',
        code: 'MODEL_OUTPUT_PARSE',
        retryable: true
      });
    }
  });

  it('上游错误映射为 PlotModelError 并保留可重试语义', async () => {
    const provider = new RealPlotModelProvider({
      chat: async () => {
        throw new OpenAiChatError('timeout', 'TIMEOUT', true);
      }
    });
    await expect(provider.generateStep(makeStepContext())).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: true
    });
  });
});

describe('RealPlotModelProvider.generateTree', () => {
  it('解析合法 JSON 并返回通过契约的节点', async () => {
    const chat = {
      chat: vi.fn(async (_input: { system: string; user: string; temperature?: number }) =>
        JSON.stringify({
          nodes: [
            { title: '第一卷', summary: '开篇', content: '正文', parent_index: null },
            { title: '开端', summary: '冲突', content: '', parent_index: 0 }
          ]
        })
      )
    };
    const provider = new RealPlotModelProvider(chat);
    const payload = await provider.generateTree(makeTreeContext());
    expect(payload.nodes).toHaveLength(2);
    expect(payload.nodes[0]).toMatchObject({ title: '第一卷', parent_index: null });
    const user = JSON.parse(String(chat.chat.mock.calls[0]![0].user));
    expect(user.source).toBe('outline');
    expect(user.input_text).toContain('雨夜');
  });

  it('不符合契约的剧情树抛可重试 MODEL_OUTPUT_PARSE', async () => {
    const provider = new RealPlotModelProvider({
      chat: async () => JSON.stringify({ nodes: [] })
    });
    await expect(provider.generateTree(makeTreeContext())).rejects.toMatchObject({
      name: 'PlotModelError',
      code: 'MODEL_OUTPUT_PARSE',
      retryable: true
    });
  });

  it('非法 JSON 抛可重试 MODEL_OUTPUT_PARSE', async () => {
    const provider = new RealPlotModelProvider({ chat: async () => 'not-json' });
    await expect(provider.generateTree(makeTreeContext())).rejects.toBeInstanceOf(PlotModelError);
  });
});

describe('buildPlotModelProvider（装配与降级）', () => {
  it('mode=mock 或凭据缺失 → Mock', () => {
    expect(buildPlotModelProvider({ mode: 'mock' })).toBeInstanceOf(MockPlotModelProvider);
    expect(buildPlotModelProvider({ mode: 'auto', mock: { delayMs: 200 } })).toBeInstanceOf(
      MockPlotModelProvider
    );
  });

  it('mode=openai 但凭据缺失 → 告警并回退 Mock', () => {
    const warn = vi.fn();
    expect(buildPlotModelProvider({ mode: 'openai', logger: { warn } })).toBeInstanceOf(
      MockPlotModelProvider
    );
    expect(warn).toHaveBeenCalledOnce();
  });

  it('凭据齐全 → 真实 Provider', () => {
    const provider = buildPlotModelProvider({
      mode: 'auto',
      openai: { baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm' }
    });
    expect(provider).toBeInstanceOf(RealPlotModelProvider);
  });
});
