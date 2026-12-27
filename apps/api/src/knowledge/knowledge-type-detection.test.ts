// M3c-3 知识库 R06 类型判定 LLM 实现（Few-shot）· real 实现单测
// 期望：Mock 合法/非法 JSON 各一例、无凭据空结果不抛错、提示词一致性断言通过。
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { KNOWLEDGE_ENTRY_TYPES } from '@storyforge/contracts';
import { TYPE_DETECTION_SYSTEM_PROMPT } from '../../../../docs/02-技术与架构/knowledge-prompts/typeDetection';
import { RealKnowledgeTypeDetection, type TypeDetectionLlmDeps } from './knowledge-type-detection.real';

/** 构造 deps：chat 为可配置 mock，logger 静默 */
function makeDeps(chat: (input: { system: string; user: string }) => Promise<string>): TypeDetectionLlmDeps {
  return { chat, logger: { warn: () => {} } };
}

describe('RealKnowledgeTypeDetection · P3b cURL 逐请求 chat 覆盖', () => {
  it('chatOverride 优先于单例 deps.chat，仅覆盖当前调用', async () => {
    const singleChat = vi.fn().mockResolvedValue('{"type":"article","confidence":0.9,"reason":"单例"}');
    const overrideChat = vi.fn().mockResolvedValue('{"type":"paper","confidence":0.95,"reason":"覆盖"}');
    const det = new RealKnowledgeTypeDetection(makeDeps(singleChat));

    // 覆盖调用：只用 chatOverride，不用单例
    const r1 = await det.detectType({ rawContent: 'x', chatOverride: overrideChat });
    expect(r1.type).toBe('paper');
    expect(r1.reason).toBe('覆盖');
    expect(overrideChat).toHaveBeenCalledTimes(1);
    expect(singleChat).not.toHaveBeenCalled();

    // 后续调用无 chatOverride：回落单例（不改单例状态）
    const r2 = await det.detectType({ rawContent: 'y' });
    expect(r2.type).toBe('article');
    expect(singleChat).toHaveBeenCalledTimes(1);
  });

  it('chatOverride 携带 model 时透传', async () => {
    const overrideChat = vi.fn().mockResolvedValue('{"type":"article","confidence":0.9,"reason":"x"}');
    const det = new RealKnowledgeTypeDetection(makeDeps(() => Promise.resolve('{"type":"article","confidence":0.9,"reason":"s"}')));

    await det.detectType({ rawContent: 'x', model: 'curl-model', chatOverride: overrideChat });
    expect(overrideChat.mock.calls[0]![0]).toMatchObject({ model: 'curl-model' });
  });

  it('chatOverride 抛错 → 空结果不抛错（fail-open）', async () => {
    const overrideChat = vi.fn().mockRejectedValue(new Error('cURL 上游失败'));
    const det = new RealKnowledgeTypeDetection(makeDeps(() => Promise.resolve('{"type":"article","confidence":0.9,"reason":"s"}')));

    const r = await det.detectType({ rawContent: 'x', chatOverride: overrideChat });
    expect(r).toEqual({ type: null, confidence: 0, reason: '' });
  });
});

describe('RealKnowledgeTypeDetection · 合法 LLM JSON', () => {
  it('返回 {type, confidence, reason} 三字段且 type ∈ 11 值', async () => {
    const chat = vi.fn().mockResolvedValue('{"type":"article","confidence":0.93,"reason":"以创作观点和经验总结为主，有完整论述逻辑"}');
    const det = new RealKnowledgeTypeDetection(makeDeps(chat));
    const r = await det.detectType({ rawContent: '正文内容', title: '标题' });

    expect(r.type).toBe('article');
    expect(r.confidence).toBe(0.93);
    expect(r.reason).toBe('以创作观点和经验总结为主，有完整论述逻辑');
    // 校验 system/user 提示词组装（system 来自真源常量，user 由 buildTypeDetectionUserPrompt 构建）
    expect(chat).toHaveBeenCalledTimes(1);
    const [call] = chat.mock.calls[0]!;
    expect(call.system).toBe(TYPE_DETECTION_SYSTEM_PROMPT);
    expect(call.user).toContain('标题：标题');
    expect(call.user).toContain('正文内容');
  });

  it('带代码围栏的 JSON 也能解析', async () => {
    const chat = vi.fn().mockResolvedValue('```json\n{"type":"paper","confidence":0.96,"reason":"具备清晰学术论文结构与研究要素"}\n```');
    const det = new RealKnowledgeTypeDetection(makeDeps(chat));
    const r = await det.detectType({ rawContent: 'x' });
    expect(r).toEqual({ type: 'paper', confidence: 0.96, reason: '具备清晰学术论文结构与研究要素' });
  });

  it('P3 收敛子项：入参携带 model 时透传到底层 chat（不传则不携带）', async () => {
    const chat = vi.fn().mockResolvedValue('{"type":"article","confidence":0.9,"reason":"x"}');
    const det = new RealKnowledgeTypeDetection(makeDeps(chat));
    await det.detectType({ rawContent: 'x', title: 't', model: 'author-kb-model' });
    expect(chat.mock.calls[0]![0]).toMatchObject({ model: 'author-kb-model' });

    await det.detectType({ rawContent: 'y' });
    expect(chat.mock.calls[1]![0]).toEqual(expect.not.objectContaining({ model: expect.anything() }));
  });
});

describe('RealKnowledgeTypeDetection · 非法/越界输出', () => {
  it('非法 JSON → 空结果不抛错（type:null, confidence:0, reason:"")', async () => {
    const chat = vi.fn().mockResolvedValue('这不是 JSON 文本');
    const det = new RealKnowledgeTypeDetection(makeDeps(chat));
    const r = await det.detectType({ rawContent: 'x' });
    expect(r).toEqual({ type: null, confidence: 0, reason: '' });
  });

  it('type 非 11 值 → 空结果', async () => {
    const chat = vi.fn().mockResolvedValue('{"type":"unknown_type","confidence":0.9,"reason":"x"}');
    const det = new RealKnowledgeTypeDetection(makeDeps(chat));
    const r = await det.detectType({ rawContent: 'x' });
    expect(r).toEqual({ type: null, confidence: 0, reason: '' });
  });

  it('confidence 越界（>1）→ 空结果', async () => {
    const chat = vi.fn().mockResolvedValue('{"type":"article","confidence":1.5,"reason":"x"}');
    const det = new RealKnowledgeTypeDetection(makeDeps(chat));
    const r = await det.detectType({ rawContent: 'x' });
    expect(r).toEqual({ type: null, confidence: 0, reason: '' });
  });

  it('confidence 非数值 → 空结果', async () => {
    const chat = vi.fn().mockResolvedValue('{"type":"article","confidence":"高","reason":"x"}');
    const det = new RealKnowledgeTypeDetection(makeDeps(chat));
    const r = await det.detectType({ rawContent: 'x' });
    expect(r).toEqual({ type: null, confidence: 0, reason: '' });
  });

  it('reason 为空 → 空结果', async () => {
    const chat = vi.fn().mockResolvedValue('{"type":"article","confidence":0.9,"reason":""}');
    const det = new RealKnowledgeTypeDetection(makeDeps(chat));
    const r = await det.detectType({ rawContent: 'x' });
    expect(r).toEqual({ type: null, confidence: 0, reason: '' });
  });
});

describe('RealKnowledgeTypeDetection · 无凭据/调用失败', () => {
  it('chat 抛错 → 空结果不抛错（可辨识，上层走规则兜底）', async () => {
    const chat = vi.fn().mockRejectedValue(new Error('NOT_CONFIGURED：无 LLM 凭据'));
    const det = new RealKnowledgeTypeDetection(makeDeps(chat));
    const r = await det.detectType({ rawContent: 'x' });
    expect(r).toEqual({ type: null, confidence: 0, reason: '' });
  });

  it('无凭据（chat 缺省）→ 空结果不抛错', async () => {
    const det = new RealKnowledgeTypeDetection({});
    const r = await det.detectType({ rawContent: 'x' });
    expect(r).toEqual({ type: null, confidence: 0, reason: '' });
  });
});

describe('RealKnowledgeTypeDetection · 提示词一致性断言（防漂移）', () => {
  it('导入的 TYPE_DETECTION_SYSTEM_PROMPT 与文档文件内容一致', () => {
    // 解析文档 .ts 文件路径（兼容 vitest cwd=apps/api 或项目根两种运行方式）
    const candidates = [
      resolve(process.cwd(), '../../docs/02-技术与架构/knowledge-prompts/typeDetection.ts'),
      resolve(process.cwd(), 'docs/02-技术与架构/knowledge-prompts/typeDetection.ts'),
      resolve(__dirname, '../../../docs/02-技术与架构/knowledge-prompts/typeDetection.ts')
    ];
    const docPath = candidates.find((p) => existsSync(p));
    expect(docPath, `找不到文档真源文件，尝试过：${candidates.join(' ; ')}`).toBeTruthy();

    const source = readFileSync(docPath!, 'utf8');
    const match = source.match(/TYPE_DETECTION_SYSTEM_PROMPT = `([\s\S]*?)`;/);
    expect(match, '文档中应存在 TYPE_DETECTION_SYSTEM_PROMPT 模板字符串').toBeTruthy();
    expect(match![1]!).toBe(TYPE_DETECTION_SYSTEM_PROMPT);
  });

  it('导入常量非空且含 11 类类型关键字（防提示词漂移）', () => {
    expect(TYPE_DETECTION_SYSTEM_PROMPT.length).toBeGreaterThan(0);
    // 11 类值来自契约 KNOWLEDGE_ENTRY_TYPES；提示词须逐一覆盖（含 few-shot 示例标记）
    for (const t of KNOWLEDGE_ENTRY_TYPES) {
      expect(TYPE_DETECTION_SYSTEM_PROMPT, `提示词缺少类型：${t}`).toContain(t);
    }
    // few-shot 示例块标记存在
    expect(TYPE_DETECTION_SYSTEM_PROMPT).toContain('===== 示例 =====');
  });
});
