// M3c-5 T09 注入契约与渲染 · 单测
// 覆盖：8 条上限、4000 字预算、长文本截断、优先级、跨作者 404、空输入、超预算降级不抛错、
//       Prompt 块渲染、input_summary 快照、开关关闭 503。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { env } from '../config/env';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { WorkEntity } from '../database/work.entity';
import {
  buildKnowledgeInputSummary,
  emptyKnowledgeInjection,
  KnowledgeInjectionService,
  normalizeInjectionExcerpt,
  planKnowledgeInjection,
  renderKnowledgePromptBlock,
  type KnowledgeInjectionCandidate
} from './knowledge-injection.service';

const AUTHOR_ID = randomUUID();
const WORK_ID = randomUUID();

function candidate(overrides: Partial<KnowledgeInjectionCandidate> = {}): KnowledgeInjectionCandidate {
  return {
    entry_id: randomUUID(),
    title: '标题',
    entry_type: 'setting',
    original_text: '正文',
    updated_at: new Date('2026-12-01T00:00:00.000Z'),
    source: 'manual',
    ...overrides
  };
}

function entryRow(overrides: Partial<KnowledgeEntryEntity> = {}): KnowledgeEntryEntity {
  return {
    id: randomUUID(),
    owner_id: AUTHOR_ID,
    library_scope: 'global',
    work_id: null,
    entry_type: 'setting',
    type_source: 'manual',
    type_confidence: null,
    title: '标题',
    title_key: '标题',
    original_text: '正文内容',
    content_hash: '0'.repeat(64),
    search_text: '',
    structured: null,
    structure_status: 'ready',
    structure_error: null,
    outline_status: null,
    outline: null,
    favorite: false,
    pinned: false,
    pinned_at: null,
    origin: 'manual',
    source_entry_id: null,
    version: 1,
    deleted_at: null,
    deleted_by: null,
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    updated_at: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides
  } as KnowledgeEntryEntity;
}

/** 最小假 DataSource：事务回调返回固定 manager，repository 按实体类型分派。 */
function fakeDataSource(input: {
  work?: { id: string; author_id: string } | null;
  entries?: KnowledgeEntryEntity[];
  refs?: KnowledgeWorkRefEntity[];
}): DataSource {
  const manager = {
    getRepository: (entity: unknown) => {
      if (entity === WorkEntity) {
        return { findOneBy: async ({ id }: { id: string }) => (input.work?.id === id ? input.work : null) };
      }
      if (entity === KnowledgeWorkRefEntity) {
        return { find: async () => input.refs ?? [] };
      }
      if (entity === KnowledgeEntryEntity) {
        return { find: async () => input.entries ?? [] };
      }
      throw new Error('unexpected repository');
    }
  };
  return {
    transaction: async <T>(fn: (m: unknown) => Promise<T>): Promise<T> => fn(manager)
  } as unknown as DataSource;
}

describe('planKnowledgeInjection · 预算与优先级', () => {
  it('空输入返回空注入', () => {
    const injection = planKnowledgeInjection([]);
    expect(injection).toEqual({ refs: [], total_chars: 0, dropped_entry_ids: [] });
    expect(renderKnowledgePromptBlock(injection)).toBe('');
  });

  it('超过 8 条只保留 8 条，其余进 dropped', () => {
    const candidates = Array.from({ length: 10 }, (_, index) =>
      candidate({ entry_id: `entry-${index}`, title: `标题${index}`, updated_at: new Date(2026, 11, 1, 0, index) })
    );
    const injection = planKnowledgeInjection(candidates);
    expect(injection.refs).toHaveLength(8);
    expect(injection.dropped_entry_ids).toHaveLength(2);
    // 同来源按 updated_at 倒序，保留最新 8 条，较早的 entry-0/entry-1 进 dropped
    expect(injection.dropped_entry_ids).toEqual(['entry-1', 'entry-0']);
  });

  it('长文本摘要截断到 400 字', () => {
    const injection = planKnowledgeInjection([candidate({ original_text: '字'.repeat(1200) })]);
    expect(injection.refs[0]!.excerpt).toHaveLength(400);
    expect(injection.total_chars).toBeLessThanOrEqual(4000);
  });

  it('正文预算 4000 字：超预算截断/丢弃且不抛错', () => {
    const candidates = Array.from({ length: 8 }, () =>
      candidate({ title: '长标题'.repeat(50).slice(0, 150), original_text: '正文'.repeat(200) })
    );
    const injection = planKnowledgeInjection(candidates);
    expect(injection.total_chars).toBeLessThanOrEqual(4000);
    expect(injection.refs.length).toBeLessThan(8);
    expect(injection.refs.length + injection.dropped_entry_ids.length).toBe(8);
  });

  it('优先级：手动词条先于推荐条目', () => {
    const manual = candidate({
      entry_id: 'manual',
      title: '手动',
      original_text: '手动'.repeat(60),
      source: 'manual',
      updated_at: new Date('2026-01-01T00:00:00.000Z')
    });
    const recommend = candidate({
      entry_id: 'recommend',
      title: '推荐',
      original_text: '推荐'.repeat(60),
      source: 'recommend',
      updated_at: new Date('2026-12-01T00:00:00.000Z')
    });
    const injection = planKnowledgeInjection([recommend, manual], { maxChars: 200 });
    expect(injection.refs.map((ref) => ref.entry_id)).toEqual(['manual']);
    expect(injection.dropped_entry_ids).toContain('recommend');
  });

  it('优先级：同源推荐条目按分层召回分数（priority）倒序，同分再按 updated_at', () => {
    const lowScore = candidate({
      entry_id: 'low',
      title: 'B 层',
      source: 'recommend',
      priority: 0.5,
      updated_at: new Date('2026-12-01T00:00:00.000Z')
    });
    const highScore = candidate({
      entry_id: 'high',
      title: 'A 层',
      source: 'recommend',
      priority: 0.9,
      updated_at: new Date('2026-01-01T00:00:00.000Z')
    });
    const tieNewer = candidate({
      entry_id: 'tie-newer',
      title: '同分较新',
      source: 'recommend',
      priority: 0.5,
      updated_at: new Date('2026-12-02T00:00:00.000Z')
    });
    const injection = planKnowledgeInjection([lowScore, highScore, tieNewer]);
    expect(injection.refs.map((ref) => ref.entry_id)).toEqual(['high', 'tie-newer', 'low']);
  });

  it('已删除条目只进 dropped，不进入 refs', () => {
    const deletedId = randomUUID();
    const injection = planKnowledgeInjection([
      candidate({ entry_id: deletedId, deleted: true }),
      candidate({ entry_id: 'kept' })
    ]);
    expect(injection.refs.map((ref) => ref.entry_id)).toEqual(['kept']);
    expect(injection.dropped_entry_ids).toEqual([deletedId]);
  });

  it('normalizeInjectionExcerpt 去换行并截断', () => {
    expect(normalizeInjectionExcerpt('第一行\n第二行\r\n第三行')).toBe('第一行 第二行 第三行');
    expect(normalizeInjectionExcerpt('x'.repeat(500))).toHaveLength(400);
  });
});

describe('renderKnowledgePromptBlock · 模板', () => {
  it('输出【参考素材】标题、类型与摘要', () => {
    const injection = planKnowledgeInjection([
      candidate({ title: '北境灵气', entry_type: 'setting', original_text: '灵气来自北境。' })
    ]);
    const block = renderKnowledgePromptBlock(injection);
    expect(block).toContain('【参考素材】');
    expect(block).toContain('《北境灵气》');
    expect(block).toContain('（设定集）');
    expect(block).toContain('灵气来自北境。');
  });
});

describe('buildKnowledgeInputSummary · 快照', () => {
  it('同时生成 knowledge_injection 与 knowledgePack', () => {
    const injection = planKnowledgeInjection([
      candidate({ entry_id: 'e1', title: '标题一' }),
      candidate({ entry_id: 'e2', title: '标题二' })
    ]);
    const summary = buildKnowledgeInputSummary(injection);
    expect(summary.knowledge_injection).toEqual(injection);
    expect(summary.knowledgePack.entry_ids).toEqual(['e1', 'e2']);
    expect(summary.knowledgePack.labels).toEqual({ e1: '标题一', e2: '标题二' });
    expect(summary.knowledgePack.total_chars).toBe(injection.total_chars);
  });
});

describe('KnowledgeInjectionService · 归属与开关', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('空 entryIds 返回空注入', async () => {
    const service = new KnowledgeInjectionService(fakeDataSource({ work: { id: WORK_ID, author_id: AUTHOR_ID } }));
    expect(await service.resolveInjection(AUTHOR_ID, WORK_ID, [])).toEqual(emptyKnowledgeInjection());
  });

  it('跨作者条目 → 404', async () => {
    const other = entryRow({ owner_id: randomUUID() });
    const service = new KnowledgeInjectionService(
      fakeDataSource({ work: { id: WORK_ID, author_id: AUTHOR_ID }, entries: [other] })
    );
    await expect(service.resolveInjection(AUTHOR_ID, WORK_ID, [other.id])).rejects.toBeInstanceOf(NotFoundException);
  });

  it('不存在的条目 → 404', async () => {
    const service = new KnowledgeInjectionService(fakeDataSource({ work: { id: WORK_ID, author_id: AUTHOR_ID } }));
    await expect(service.resolveInjection(AUTHOR_ID, WORK_ID, [randomUUID()])).rejects.toBeInstanceOf(
      NotFoundException
    );
  });

  it('本人全局条目注入成功', async () => {
    const own = entryRow();
    const service = new KnowledgeInjectionService(
      fakeDataSource({ work: { id: WORK_ID, author_id: AUTHOR_ID }, entries: [own] })
    );
    const injection = await service.resolveInjection(AUTHOR_ID, WORK_ID, [own.id]);
    expect(injection.refs).toHaveLength(1);
    expect(injection.refs[0]!.entry_id).toBe(own.id);
    expect(injection.total_chars).toBeLessThanOrEqual(4000);
  });

  it('开关关闭 → 503；生成侧 fail-open 返回空注入', async () => {
    const saved = env.KNOWLEDGE_INJECTION;
    env.KNOWLEDGE_INJECTION = false;
    try {
      const service = new KnowledgeInjectionService(fakeDataSource({ work: { id: WORK_ID, author_id: AUTHOR_ID } }));
      await expect(service.resolveInjection(AUTHOR_ID, WORK_ID, [randomUUID()])).rejects.toBeInstanceOf(
        ServiceUnavailableException
      );
      expect(await service.resolveForGeneration(AUTHOR_ID, WORK_ID, [randomUUID()])).toEqual(
        emptyKnowledgeInjection()
      );
    } finally {
      env.KNOWLEDGE_INJECTION = saved;
    }
  });
});
