import { Injectable } from '@nestjs/common';
import type { KnowledgeEntryStructured, KnowledgeEntryType } from '@storyforge/contracts';
import {
  STRUCTURED_SCHEMAS,
  chunkText,
  emptyStructured,
  mergeStructured,
  type KnowledgeStructureProvider,
  type StructureBlock,
  type StructureInput,
  type StructuredResult
} from './structure.provider';
import type { KnowledgeLlmContext, KnowledgeLlmProvider } from './knowledge-llm.provider';
// 约束：提示词文本一律导入自 docs/02-技术与架构/knowledge-prompts/structuredPrompts.ts，不得复制。
import { buildStructuredUserPrompt, getStructuredSystemPrompt } from '../../../../docs/02-技术与架构/knowledge-prompts/structuredPrompts';

/** 单次作业最大处理字符数（F2 §5.3 末段） */
const MAX_INPUT_CHARS = 8_000_000;

/**
 * 真实结构化 Provider（M3b 接入 Coze / 真实模型时启用）。
 *
 * 复用旧一代 `KnowledgeLlmProvider` 端口（detectType / parseArticle / parsePaper /
 * parseNovel / parseInspiration / enrichInspiration）：
 *  - 按 entryType 调用对应 parse 方法生成局部结构；
 *  - 逐块结构化，失败块降级为空结构（保留原文文本）并记录警告；
 *  - 单次作业超出 F2 §5.3 的 8,000,000 字符上限返回业务错误。
 *
 * 11 类扩展（R05）：旧端口只提供四类 parse 方法；六类新类型经 `chat` 通道
 * 调用真实模型（提示词导入自 docs，不硬编码），LLM 原始输出按 `entry_type`
 * 取对应 schema 校验，不通过即降级为空结构 + `BLOCK_STRUCTURE_INVALID` 警告，
 * 由 handler 落 `structure_status='failed'`。
 */
@Injectable()
export class LlmKnowledgeStructureProvider implements KnowledgeStructureProvider {
  constructor(
    private readonly llm: KnowledgeLlmProvider,
    /** 可选：真实模型聊天通道（M3b 接入时注入）。缺省时六类新类型走降级。
     * P3 收敛子项：入参支持可选 model（逐请求模型覆盖），底层按需透传到 OpenAI client。 */
    private readonly chat?: (input: { system: string; user: string; model?: string }) => Promise<string>
  ) {}

  async structure(entry: StructureInput): Promise<StructuredResult> {
    // F2 §5.3：单次作业最多 8,000,000 字符，超出返回业务错误
    if (entry.rawContent.length > MAX_INPUT_CHARS) {
      throw new Error('KNOWLEDGE_TEXT_TOO_LARGE');
    }

    const blocks = chunkText(entry.rawContent, entry);
    if (blocks.length === 0) {
      return { structured: emptyStructured(entry.entryType), blockCount: 0, warnings: [] };
    }

    const warnings: string[] = [];
    const baseContext: KnowledgeLlmContext = {
      rawContent: entry.rawContent,
      title: entry.title ?? '',
      source: entry.entryType,
      relatedContexts: entry.relatedContexts ?? [],
      ...(entry.model ? { model: entry.model } : {})
    };

    // 逐块结构化：失败块降级为空结构，不中断整体
    for (const block of blocks) {
      try {
        // P3b：cURL 条目逐请求 chat 覆盖，优先于单例依赖；仅覆盖当前调用
        block.structured = await this.parseBlock(block, baseContext, entry.chatOverride);
      } catch (err) {
        warnings.push(`BLOCK_STRUCTURE_FAILED:${block.order}`);
        block.structured = emptyStructured(entry.entryType);
      }
    }

    const merged = mergeStructured(blocks, entry);
    return { ...merged, warnings: [...warnings, ...merged.warnings] };
  }

  /**
   * 按 entryType 生成局部结构：
   *  - 旧四类（article / setting / paper / novel / inspiration）走 `KnowledgeLlmProvider` 端口；
   *  - 六类新类型（R05）走真实模型通道，提示词从 docs 导入、输出按 entry_type schema 校验；
   *    LLM 不可用或输出不通过校验 → 返回空结构（降级，handler 落 failed）。
   */
  private async parseBlock(
    block: StructureBlock,
    baseContext: KnowledgeLlmContext,
    chatOverride?: (input: { system: string; user: string; model?: string }) => Promise<string>
  ): Promise<KnowledgeEntryStructured> {
    const ctx: KnowledgeLlmContext = { ...baseContext, rawContent: block.text };
    switch (block.type) {
      case 'paper':
        return adaptPaper(await this.llm.parsePaper(ctx));
      case 'novel':
        return adaptNovel(await this.llm.parseNovel(ctx));
      case 'inspiration':
        return adaptInspiration(await this.llm.parseInspiration(ctx));
      case 'article':
      case 'setting':
        return adaptArticle(await this.llm.parseArticle(ctx), block.type === 'setting' ? 'setting' : 'article');
      default: {
        // 六类新类型：真实模型 + 按 entry_type 校验
        const entry = {
          entryId: baseContext.title ?? block.type,
          rawContent: baseContext.rawContent,
          entryType: block.type,
          ...(baseContext.title ? { title: baseContext.title } : {}),
          ...(baseContext.model ? { model: baseContext.model } : {}),
          relatedContexts: baseContext.relatedContexts ?? [],
          ...(chatOverride ? { chatOverride } : {})
        };
        const validated = await this.parseWithPrompt(entry, block);
        return validated ?? emptyFor(block.type);
      }
    }
  }

  /**
   * 六类新类型的真实模型通道：提示词从 docs 导入，输出 JSON 按 `entry_type`
   * 取对应 schema 校验（11 类机制），不通过返回 null 由调用方降级。
   */
  async parseWithPrompt(
    entry: StructureInput,
    block: StructureBlock
  ): Promise<KnowledgeEntryStructured | null> {
    // P3b：cURL 条目逐请求 chat 覆盖，优先于单例依赖；仅覆盖当前调用
    const chat = entry.chatOverride ?? this.chat;
    if (!chat) return null;
    const system = getStructuredSystemPrompt(entry.entryType);
    const user = buildStructuredUserPrompt(
      entry.entryType,
      entry.title ?? '',
      block.text,
      {
        candidateEntries: (entry.relatedContexts ?? []).join('\n')
      }
    );
    const raw = await chat({ system, user, ...(entry.model ? { model: entry.model } : {}) });
    const parsed = parseJsonObject(raw);
    if (!parsed) return null;
    return validateStructured(parsed, entry.entryType);
  }
}

// ───────────────────────────── 旧结构 → 契约结构适配 ─────────────────────────────

/** 旧 ArticleStructured { paragraphs, key_points, summary, tag_list } → 契约 article / setting */
function adaptArticle(s: { paragraphs: string[]; key_points: string[]; summary: string; tag_list: string[] }, type: 'article' | 'setting'): KnowledgeEntryStructured {
  return {
    entry_type: type,
    paragraphs: s.paragraphs.map((content, i) => ({ order: i + 1, content })),
    key_points: s.key_points,
    summary: s.summary,
    tag_list: s.tag_list
  };
}

/** 旧 PaperStructured → 契约 paper（research_method→research_method, core_conclusion→core_conclusion, design_insight→design_insight） */
function adaptPaper(s: {
  research_question: string;
  research_method: string;
  core_conclusion: string;
  limitation: string;
  design_insight: string;
}): KnowledgeEntryStructured {
  return {
    entry_type: 'paper',
    research_question: s.research_question,
    research_method: s.research_method,
    core_conclusion: s.core_conclusion,
    limitation: s.limitation,
    design_insight: s.design_insight
  };
}

/** 旧 NovelStructured { characters, plot_lines, narrative_style, world_setting } → 契约 novel */
function adaptNovel(s: {
  characters: string[];
  plot_lines: string[];
  narrative_style: string[];
  world_setting: string;
}): KnowledgeEntryStructured {
  return {
    entry_type: 'novel',
    characters: (s.characters ?? []).map((name) => ({ name, description: '' })),
    plot_lines: (s.plot_lines ?? []).map((summary) => ({ type: 'main', summary })),
    narrative_style: s.narrative_style ?? [],
    world_setting: s.world_setting
  };
}

/** 旧 InspirationStructured { raw_text, enriched_text, related_ids } → 契约 inspiration */
function adaptInspiration(s: { raw_text: string; enriched_text: string; related_ids: string[] }): KnowledgeEntryStructured {
  return {
    entry_type: 'inspiration',
    raw_text: s.raw_text,
    enriched_text: s.enriched_text,
    related_ids: s.related_ids
  };
}

/**
 * 生成指定类型的空结构化结果（块失败 / schema 校验不通过时的降级占位）。
 * 直接复用 structure.provider 的 11 类映射，保持单一来源。
 */
function emptyFor(type: KnowledgeEntryType): KnowledgeEntryStructured {
  return emptyStructured(type);
}

// ───────────────────────────── LLM 原始输出解析 / 校验 ─────────────────────────────

/** 剥代码围栏 + JSON.parse，失败返回 null */
function parseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    const obj = JSON.parse(trimmed) as unknown;
    return typeof obj === 'object' && obj !== null ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 按 `entry_type` 取对应 schema 校验 LLM 原始输出（11 类机制）。
 * 校验通过返回注入 `entry_type` 判别键的结构化对象；不通过返回 null（调用方降级）。
 */
function validateStructured(parsed: Record<string, unknown>, entryType: KnowledgeEntryType): KnowledgeEntryStructured | null {
  const schema = STRUCTURED_SCHEMAS[entryType] as {
    safeParse: (v: unknown) => { success: true; data: Record<string, unknown> } | { success: false; data?: never };
  };
  const res = schema.safeParse({ ...parsed, entry_type: entryType });
  if (!res.success) return null;
  return { ...res.data, entry_type: entryType } as KnowledgeEntryStructured;
}