// M3c-3 知识库枚举常量：实体类型与迁移 CHECK 共用同一份清单，避免两处漂移
// 清单来源：docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §2.2

import { KNOWLEDGE_ENTRY_TYPES as CONTRACT_KNOWLEDGE_ENTRY_TYPES } from '@storyforge/contracts';

// 条目类型 11 值：单一来源为 @storyforge/contracts（R04 单一来源化），本文件仅转发，禁止再硬编码清单
export const KNOWLEDGE_ENTRY_TYPES = CONTRACT_KNOWLEDGE_ENTRY_TYPES;
export const KNOWLEDGE_LIBRARY_SCOPES = ['global', 'work'] as const;
export const KNOWLEDGE_STRUCTURE_STATUSES = ['pending', 'structuring', 'ready', 'failed'] as const;
export const KNOWLEDGE_OUTLINE_STATUSES = ['pending', 'ready', 'failed'] as const;
export const KNOWLEDGE_ORIGINS = ['manual', 'upload', 'markdown_import', 'backup', 'ref_copy', 'coze_import'] as const;
export const KNOWLEDGE_LINK_KINDS = ['manual', 'inspiration_auto'] as const;
export const KNOWLEDGE_JOB_KINDS = [
  'ingest',
  'structure',
  'outline',
  'export_markdown',
  'export_backup',
  'import_markdown',
  'restore_backup',
  // M3c-5 T05：批量标签建议作业
  'tag_suggest',
  // W18 T01：合并建议相似度扫描（只建议不合并）
  'merge_scan',
  // 接口契约 §5.7.2：库务 Job 的 kind 即 kb.* 工具名（与 M3c-3 作业共表）
  // 单列清单同时供历史迁移重建 CHECK 使用，保证任意重建都包含 kb.*
  'kb.type_detect',
  'kb.structure',
  'kb.auto_tag',
  'kb.link_suggest',
  'kb.consistency_check'
] as const;
export const KNOWLEDGE_JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
// 接口契约 §5.7.2：库务 Job 的 kb.* 子集（工具注册与回滚清理的单一来源）
export const KNOWLEDGE_AGENT_JOB_KINDS = [
  'kb.type_detect',
  'kb.structure',
  'kb.auto_tag',
  'kb.link_suggest',
  'kb.consistency_check'
] as const;
export const KNOWLEDGE_JOB_EVENT_TYPES = [
  'queued',
  'running',
  'progress',
  'succeeded',
  'failed',
  'cancelled'
] as const;

export type KnowledgeEntryType = (typeof KNOWLEDGE_ENTRY_TYPES)[number];
export type KnowledgeLibraryScope = (typeof KNOWLEDGE_LIBRARY_SCOPES)[number];
export type KnowledgeStructureStatus = (typeof KNOWLEDGE_STRUCTURE_STATUSES)[number];
export type KnowledgeOutlineStatus = (typeof KNOWLEDGE_OUTLINE_STATUSES)[number];
export type KnowledgeOrigin = (typeof KNOWLEDGE_ORIGINS)[number];
export type KnowledgeLinkKind = (typeof KNOWLEDGE_LINK_KINDS)[number];
export type KnowledgeJobKind = (typeof KNOWLEDGE_JOB_KINDS)[number];
export type KnowledgeJobStatus = (typeof KNOWLEDGE_JOB_STATUSES)[number];
export type KnowledgeJobEventType = (typeof KNOWLEDGE_JOB_EVENT_TYPES)[number];

// 迁移 SQL 的 IN 列表：复用 character-enums 的实现
export { sqlStringList } from './character-enums';
