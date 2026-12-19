import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AGENT_VERSION_MAX,
  DEFAULT_AVATAR_MAX_BYTES,
  DEFAULT_CHARACTER_LIST_LIMITS,
  DEFAULT_COLLAB_MAX_CITATIONS,
  DEFAULT_KNOWLEDGE_CHUNKING,
  DEFAULT_KNOWLEDGE_CHUNK_SIZE,
  DEFAULT_KNOWLEDGE_CHUNK_THRESHOLD,
  DEFAULT_KNOWLEDGE_CONFIDENCE_THRESHOLDS,
  DEFAULT_KNOWLEDGE_LINK_SIMILARITY_THRESHOLD,
  DEFAULT_KNOWLEDGE_STRUCTURE_SIMILARITY_THRESHOLD,
  DEFAULT_KNOWLEDGE_UPLOAD_MAX_BYTES,
  resolveAgentVersionMax,
  resolveAvatarMaxBytes,
  resolveCharacterListLimits,
  resolveCollabMaxCitations,
  resolveKnowledgeChunking,
  resolveKnowledgeConfidenceThresholds,
  resolveKnowledgeLinkSimilarityThreshold,
  resolveKnowledgeStructureSimilarityThreshold,
  resolveKnowledgeUploadMaxBytes
} from './feature-limits';

// W28 P1 后端批次解析层纯单测（不连 DB）：默认不变 + 作者覆盖生效 + 越界钳制 + 脏值回落。
// 五组键分别对应 #12/#13（角色列表）、#14（头像）、#16（协同引用）、#20（版本保留）、#5（知识库上传）。
// 知识库作者上下文批次：分块阈值/大小、自动关联与结构去重相似度、类型识别两段阈值。

const MB = 1024 * 1024;

describe('角色列表额度（#12 / #13）', () => {
  it('无作者覆盖 → 与 P0 常量一致（默认 200 / 上限 500）', () => {
    expect(DEFAULT_CHARACTER_LIST_LIMITS).toEqual({ defaultLimit: 200, maxLimit: 500 });
    expect(resolveCharacterListLimits()).toEqual({ defaultLimit: 200, maxLimit: 500 });
    expect(resolveCharacterListLimits({})).toEqual({ defaultLimit: 200, maxLimit: 500 });
  });

  it('作者覆盖生效', () => {
    expect(
      resolveCharacterListLimits({
        'character.list_default_limit': 50,
        'character.list_max_limit': 800
      })
    ).toEqual({ defaultLimit: 50, maxLimit: 800 });
  });

  it('越界按注册表 min–max 钳制', () => {
    expect(
      resolveCharacterListLimits({
        'character.list_default_limit': 5,
        'character.list_max_limit': 99999
      })
    ).toEqual({ defaultLimit: 20, maxLimit: 2000 });
  });

  it('默认条数超过单次上限 → 按上限收敛，不报错', () => {
    expect(
      resolveCharacterListLimits({
        'character.list_default_limit': 900,
        'character.list_max_limit': 300
      })
    ).toEqual({ defaultLimit: 300, maxLimit: 300 });
  });

  it('脏值（非数字 / NaN / null）回落默认', () => {
    expect(
      resolveCharacterListLimits({
        'character.list_default_limit': 'abc' as never,
        'character.list_max_limit': Number.NaN
      })
    ).toEqual({ defaultLimit: 200, maxLimit: 500 });
    expect(
      resolveCharacterListLimits({
        'character.list_default_limit': null as never,
        'character.list_max_limit': undefined as never
      })
    ).toEqual({ defaultLimit: 200, maxLimit: 500 });
  });

  it('小数按整数取下界', () => {
    expect(
      resolveCharacterListLimits({
        'character.list_default_limit': 99.9,
        'character.list_max_limit': 300.7
      })
    ).toEqual({ defaultLimit: 99, maxLimit: 300 });
  });
});

describe('角色头像体积（#14）', () => {
  it('无作者覆盖 → 1MB（与 P0 常量一致）', () => {
    expect(DEFAULT_AVATAR_MAX_BYTES).toBe(1 * MB);
    expect(resolveAvatarMaxBytes()).toBe(1 * MB);
  });

  it('作者覆盖生效', () => {
    expect(resolveAvatarMaxBytes({ 'character.avatar_max_mb': 4 })).toBe(4 * MB);
  });

  it('越界按注册表 min–max 钳制（1–10MB）', () => {
    expect(resolveAvatarMaxBytes({ 'character.avatar_max_mb': 0 })).toBe(1 * MB);
    expect(resolveAvatarMaxBytes({ 'character.avatar_max_mb': 999 })).toBe(10 * MB);
  });

  it('脏值回落默认', () => {
    expect(resolveAvatarMaxBytes({ 'character.avatar_max_mb': Number.NaN })).toBe(1 * MB);
    expect(resolveAvatarMaxBytes({ 'character.avatar_max_mb': '3' as never })).toBe(1 * MB);
  });
});

describe('协同引用上限（#16）', () => {
  it('无作者覆盖 → 8（与 P0 常量一致）', () => {
    expect(DEFAULT_COLLAB_MAX_CITATIONS).toBe(8);
    expect(resolveCollabMaxCitations()).toBe(8);
  });

  it('作者覆盖生效', () => {
    expect(resolveCollabMaxCitations({ 'plot.collab_max_citations': 20 })).toBe(20);
  });

  it('越界按注册表 min–max 钳制（1–50）', () => {
    expect(resolveCollabMaxCitations({ 'plot.collab_max_citations': 0 })).toBe(1);
    expect(resolveCollabMaxCitations({ 'plot.collab_max_citations': 999 })).toBe(50);
  });

  it('脏值回落默认', () => {
    expect(resolveCollabMaxCitations({ 'plot.collab_max_citations': Number.POSITIVE_INFINITY })).toBe(8);
  });
});

describe('智能体版本保留数（#20）', () => {
  it('无作者覆盖 → 50（与 P0 常量一致）', () => {
    expect(DEFAULT_AGENT_VERSION_MAX).toBe(50);
    expect(resolveAgentVersionMax()).toBe(50);
  });

  it('作者覆盖生效', () => {
    expect(resolveAgentVersionMax({ 'ai.agent_version_max': 120 })).toBe(120);
  });

  it('越界按注册表 min–max 钳制（5–500）', () => {
    expect(resolveAgentVersionMax({ 'ai.agent_version_max': 1 })).toBe(5);
    expect(resolveAgentVersionMax({ 'ai.agent_version_max': 100000 })).toBe(500);
  });

  it('脏值回落默认', () => {
    expect(resolveAgentVersionMax({ 'ai.agent_version_max': false as never })).toBe(50);
  });
});

describe('知识库单文件上传上限（#5）', () => {
  it('无作者覆盖 → 20MB（与 P0 常量一致）', () => {
    expect(DEFAULT_KNOWLEDGE_UPLOAD_MAX_BYTES).toBe(20 * MB);
    expect(resolveKnowledgeUploadMaxBytes()).toBe(20 * MB);
  });

  it('作者覆盖生效', () => {
    expect(resolveKnowledgeUploadMaxBytes({ 'knowledge.upload_max_mb': 50 })).toBe(50 * MB);
  });

  it('越界按注册表 min–max 钳制（1–200MB，hard_max=200）', () => {
    expect(resolveKnowledgeUploadMaxBytes({ 'knowledge.upload_max_mb': 0 })).toBe(1 * MB);
    expect(resolveKnowledgeUploadMaxBytes({ 'knowledge.upload_max_mb': 9999 })).toBe(200 * MB);
  });

  it('脏值回落默认', () => {
    expect(resolveKnowledgeUploadMaxBytes({ 'knowledge.upload_max_mb': Number.NaN })).toBe(20 * MB);
  });
});

describe('知识库分块阈值与单块大小', () => {
  it('无作者覆盖 → 6000 / 3000（与接线前常量一致）', () => {
    expect(DEFAULT_KNOWLEDGE_CHUNK_THRESHOLD).toBe(6000);
    expect(DEFAULT_KNOWLEDGE_CHUNK_SIZE).toBe(3000);
    expect(DEFAULT_KNOWLEDGE_CHUNKING).toEqual({ threshold: 6000, chunkSize: 3000 });
    expect(resolveKnowledgeChunking()).toEqual({ threshold: 6000, chunkSize: 3000 });
  });

  it('作者覆盖生效', () => {
    expect(
      resolveKnowledgeChunking({
        'knowledge.chunk_threshold': 12000,
        'knowledge.chunk_size': 4000
      })
    ).toEqual({ threshold: 12000, chunkSize: 4000 });
  });

  it('越界按注册表 min–max 钳制（阈值 1000–32000，单块 500–16000）', () => {
    expect(
      resolveKnowledgeChunking({
        'knowledge.chunk_threshold': 100,
        'knowledge.chunk_size': 99_999
      })
    ).toEqual({ threshold: 1000, chunkSize: 1000 });
    expect(
      resolveKnowledgeChunking({
        'knowledge.chunk_threshold': 99_999,
        'knowledge.chunk_size': 99_999
      })
    ).toEqual({ threshold: 32000, chunkSize: 16000 });
  });

  it('单块大小超过分块阈值 → 按阈值收敛，不报错', () => {
    expect(
      resolveKnowledgeChunking({
        'knowledge.chunk_threshold': 2000,
        'knowledge.chunk_size': 8000
      })
    ).toEqual({ threshold: 2000, chunkSize: 2000 });
  });

  it('脏值（非数字 / NaN / 缺失）回落默认', () => {
    expect(
      resolveKnowledgeChunking({
        'knowledge.chunk_threshold': 'abc' as never,
        'knowledge.chunk_size': Number.NaN
      })
    ).toEqual({ threshold: 6000, chunkSize: 3000 });
    expect(
      resolveKnowledgeChunking({
        'knowledge.chunk_threshold': null as never,
        'knowledge.chunk_size': undefined as never
      })
    ).toEqual({ threshold: 6000, chunkSize: 3000 });
  });

  it('小数按整数取下界', () => {
    expect(
      resolveKnowledgeChunking({
        'knowledge.chunk_threshold': 6000.9,
        'knowledge.chunk_size': 3000.9
      })
    ).toEqual({ threshold: 6000, chunkSize: 3000 });
  });
});

describe('知识库相似度阈值（自动关联 / 结构去重）', () => {
  it('无作者覆盖 → 0.15 / 0.35（与接线前常量一致）', () => {
    expect(DEFAULT_KNOWLEDGE_LINK_SIMILARITY_THRESHOLD).toBe(0.15);
    expect(DEFAULT_KNOWLEDGE_STRUCTURE_SIMILARITY_THRESHOLD).toBe(0.35);
    expect(resolveKnowledgeLinkSimilarityThreshold()).toBe(0.15);
    expect(resolveKnowledgeStructureSimilarityThreshold()).toBe(0.35);
  });

  it('作者覆盖生效（保留小数，不被取整）', () => {
    expect(
      resolveKnowledgeLinkSimilarityThreshold({ 'knowledge.link_similarity_threshold': 0.42 })
    ).toBe(0.42);
    expect(
      resolveKnowledgeStructureSimilarityThreshold({ 'knowledge.structure_similarity_threshold': 0.6 })
    ).toBe(0.6);
  });

  it('越界按 0–1 钳制', () => {
    expect(resolveKnowledgeLinkSimilarityThreshold({ 'knowledge.link_similarity_threshold': -1 })).toBe(0);
    expect(resolveKnowledgeLinkSimilarityThreshold({ 'knowledge.link_similarity_threshold': 9 })).toBe(1);
    expect(
      resolveKnowledgeStructureSimilarityThreshold({ 'knowledge.structure_similarity_threshold': -0.2 })
    ).toBe(0);
    expect(resolveKnowledgeStructureSimilarityThreshold({ 'knowledge.structure_similarity_threshold': 2 })).toBe(1);
  });

  it('脏值回落默认', () => {
    expect(
      resolveKnowledgeLinkSimilarityThreshold({ 'knowledge.link_similarity_threshold': 'high' as never })
    ).toBe(0.15);
    expect(
      resolveKnowledgeStructureSimilarityThreshold({
        'knowledge.structure_similarity_threshold': Number.NaN
      })
    ).toBe(0.35);
  });
});

describe('知识库类型识别两段阈值', () => {
  it('无作者覆盖 → 0.75 / 0.5（与接线前常量一致）', () => {
    expect(DEFAULT_KNOWLEDGE_CONFIDENCE_THRESHOLDS).toEqual({ auto: 0.75, confirm: 0.5 });
    expect(resolveKnowledgeConfidenceThresholds()).toEqual({ auto: 0.75, confirm: 0.5 });
  });

  it('作者覆盖生效', () => {
    expect(
      resolveKnowledgeConfidenceThresholds({
        'knowledge.confidence_auto_threshold': 0.9,
        'knowledge.confidence_confirm_threshold': 0.7
      })
    ).toEqual({ auto: 0.9, confirm: 0.7 });
  });

  it('越界按 0–1 钳制', () => {
    expect(
      resolveKnowledgeConfidenceThresholds({
        'knowledge.confidence_auto_threshold': 2,
        'knowledge.confidence_confirm_threshold': -1
      })
    ).toEqual({ auto: 1, confirm: 0 });
  });

  it('待确认阈值超过自动阈值 → 按自动阈值收敛，不报错（区间为空仍可分流）', () => {
    expect(
      resolveKnowledgeConfidenceThresholds({
        'knowledge.confidence_auto_threshold': 0.6,
        'knowledge.confidence_confirm_threshold': 0.9
      })
    ).toEqual({ auto: 0.6, confirm: 0.6 });
  });

  it('脏值回落默认', () => {
    expect(
      resolveKnowledgeConfidenceThresholds({
        'knowledge.confidence_auto_threshold': false as never,
        'knowledge.confidence_confirm_threshold': Number.POSITIVE_INFINITY
      })
    ).toEqual({ auto: 0.75, confirm: 0.5 });
  });
});
