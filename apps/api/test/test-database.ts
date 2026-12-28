import { resolve } from 'node:path';
import { Client } from 'pg';
import { config } from 'dotenv';
import type { DataSource } from 'typeorm';

config({ path: resolve(__dirname, '../../../.env') });

export const DEFAULT_TEST_DATABASE_URL = 'postgresql://storyforge:storyforge@127.0.0.1:5433/storyforge_test';
export const TEST_DATABASE_ADVISORY_LOCK_KEY = [0x53544f52, 0x54455354] as const;
// 隔离测试库 DDL（CREATE/DROP DATABASE）的跨进程串行化锁 key。PostgreSQL 的这些 DDL
// 需要在 pg_database 系统表上持有全局排他锁，多个分片 job（独立进程）同时创建/删除各自
// 的隔离测试库时会互相阻塞，导致 beforeAll "Hook timed out"。此锁在 /postgres 管理员会话
// 上串行化所有隔离库 DDL。注意：advisory lock 是数据库实例级共享资源，key 必须区别于
// TEST_DATABASE_ADVISORY_LOCK_KEY（后者在分片库会话上持有），否则会与 global-setup 的
// 分片库锁互相冲突。两值均 < 2^31-1，落在 pg_advisory_lock(int,int) 重载范围内。
export const ISOLATED_DATABASE_DDL_LOCK_KEY = [0x53544f52, 0x4444534c] as const;

// CI 分片（方案 A）：由 CI 注入的稳定环境变量决定库名，不再依赖 VITEST_POOL_ID。
// VITEST_POOL_ID 是 Vitest 内部动态分配、可能复用的池内标识，把它当「全局资源路由」
// 会在多 fork 下错位（这正是此前三次实验失败的根因）。CI_SHARD_INDEX 由 CI 层的
// matrix job 注入，每个 job 是一个独立进程，值在整个 job 生命周期内恒定，可安全
// 用于数据库命名。未设置时回退到主库 storyforge_test（单库串行模式，行为不变）。
export interface TestDatabaseShard {
  index: number;
  total: number;
  url: string;
}

export function testDatabaseShard(): TestDatabaseShard {
  const indexRaw = process.env.CI_SHARD_INDEX;
  const totalRaw = process.env.CI_SHARD_TOTAL;
  // 直接读原始 TEST_DATABASE_URL/默认值，不经过 testDatabaseUrl()——后者在设置了
  // CI_SHARD_INDEX 时会回调本函数，导致无限递归。这里只负责「读原始主库 URL + 派生分片名」。
  const baseUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  if (indexRaw === undefined || totalRaw === undefined) {
    return { index: 0, total: 1, url: baseUrl };
  }
  const index = Number(indexRaw);
  const total = Number(totalRaw);
  // 1-based：分片号取值区间为 [1, total]，4/4 是合法的最后一片。
  if (!Number.isInteger(index) || !Number.isInteger(total) || index < 1 || total < 1 || index > total) {
    throw new Error(`Invalid CI_SHARD_INDEX/CI_SHARD_TOTAL: ${indexRaw}/${totalRaw} (require 1<=index<=total, total>=1)`);
  }
  const base = new URL(baseUrl);
  const name = `storyforge_test_shard_${index}_test`;
  base.pathname = `/${name}`;
  return { index, total, url: base.toString() };
}

export function assertTestDatabaseUrl(value: string): void {
  const url = new URL(value);
  const database = url.pathname.replace(/^\//, '');
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || !database.endsWith('_test')) {
    throw new Error('Test database URL must use PostgreSQL and a database name ending in _test');
  }
}

export function testDatabaseUrl(): string {
  const value = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  assertTestDatabaseUrl(value);
  // 方案 A（CI 分片）：设置了 CI_SHARD_INDEX/CI_SHARD_TOTAL 时，把库名派生为
  // storyforge_test_shard_<index>_test，让所有测试路径（fixture / e2e / reset）自动
  // 落到当前分片库，无需逐处改调用点。未设置时返回主库，行为与单库串行完全一致。
  if (process.env.CI_SHARD_INDEX !== undefined && process.env.CI_SHARD_TOTAL !== undefined) {
    const shard = testDatabaseShard();
    return shard.url;
  }
  return value;
}

// 从测试库 URL 派生一个管理员连接串（连 postgres 系统库），用于创建/删除隔离测试库。
function adminPostgresUrl(): string {
  const url = new URL(testDatabaseUrl());
  url.pathname = '/postgres';
  return url.toString();
}

// 分片激活时给隔离库名追加分片后缀，避免多个分片 job 创建同名隔离库互相覆盖。
// 未激活时原样返回（单库串行行为不变）。
function shardQualifiedName(name: string): string {
  if (process.env.CI_SHARD_INDEX === undefined || process.env.CI_SHARD_TOTAL === undefined) {
    return name;
  }
  const { index } = testDatabaseShard();
  return `${name.replace(/_test$/, '')}_shard_${index}_test`;
}

// 创建并返回一个「每次全新」的隔离测试库，用于需要真实 DROP+migrate 周期的用例
// （legacy-verify / migrate-legacy-data：它们每次 beforeEach 都 drop 全部表并重跑迁移，
// 与主库走 TRUNCATE 的其余文件天然互斥，绝不能共用同一库，否则分片并行时 DROP 与
// TRUNCATE 并发抢锁导致 deadlock / "does not exist"）。
// 返回 URL 满足 _test 后缀断言；调用方负责 afterAll 时删除（dropIsolatedTestDatabase）。
// 在 /postgres 管理员会话上执行数据库级 DDL（CREATE/DROP DATABASE），并用 advisory lock
// 串行化。advisory lock 是会话绑定的，必须与 DDL 在同一连接上获取、执行与释放，否则锁无效。
export async function runAdminDatabaseDdl(statements: string[]): Promise<void> {
  const admin = new Client({ connectionString: adminPostgresUrl() });
  await admin.connect();
  try {
    await admin.query('SELECT pg_advisory_lock($1, $2)', [...ISOLATED_DATABASE_DDL_LOCK_KEY]);
  } catch (error) {
    await admin.end();
    throw error;
  }
  try {
    for (const sql of statements) await admin.query(sql);
  } finally {
    try {
      await admin.query('SELECT pg_advisory_unlock($1, $2)', [...ISOLATED_DATABASE_DDL_LOCK_KEY]);
    } finally {
      await admin.end();
    }
  }
}

export async function createIsolatedTestDatabase(name: string): Promise<string> {
  const qualified = shardQualifiedName(name);
  if (!qualified.endsWith('_test')) throw new Error(`Isolated test database name must end with _test: ${qualified}`);
  await runAdminDatabaseDdl([`DROP DATABASE IF EXISTS ${qualified}`, `CREATE DATABASE ${qualified}`]);
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${qualified}`;
  return url.toString();
}

export async function dropIsolatedTestDatabase(name: string): Promise<void> {
  const qualified = shardQualifiedName(name);
  await runAdminDatabaseDdl([`DROP DATABASE IF EXISTS ${qualified}`]);
}

function assertTestDataSource(dataSource: DataSource): void {
  const url = (dataSource.options as { url?: string }).url;
  if (!url) throw new Error('Test data source must be created from a PostgreSQL URL');
  assertTestDatabaseUrl(url);
}

export async function dropWritingAndAuthTables(dataSource: DataSource): Promise<void> {
  assertTestDataSource(dataSource);
  // M3c-2 角色版图表（先删引用表，按 FK 依赖倒序）
  // RA-5 T01 任务组引用 works / chapters / characters，先删
  await dataSource.query('DROP TABLE IF EXISTS duet_groups CASCADE');
  // M-Rec-1 T01 推荐事件引用 authors / works，先删（漏列会导致 migrations 记录被清而表残留，
  // 下次 runMigrations 报 "recommendation_events already exists" 并整批回滚）
  await dataSource.query('DROP TABLE IF EXISTS recommendation_events CASCADE');
  // W20 T03 推荐负反馈引用 authors / works / knowledge_entries，必须在 knowledge_entries 之前删除；
  // 漏列会让 migrations 记录被清而表残留，下次 runMigrations 报 "recommendation_feedback already exists"
  // 并整批回滚（同 recommendation_events 的历史缺陷）
  await dataSource.query('DROP TABLE IF EXISTS recommendation_feedback CASCADE');
  // M3c-6 T01 章末钩子引用 chapters，必须在 chapters 之前删除
  await dataSource.query('DROP TABLE IF EXISTS chapter_hooks CASCADE');
  // M3c-6 T21 读者反馈关联引用 works / knowledge_entries / chapters，必须在三者之前删除；
  // 表上挂了 chapters 的 BEFORE DELETE 触发器，DROP TABLE 时一并消失
  await dataSource.query('DROP TABLE IF EXISTS reader_feedback_links CASCADE');
  // M3c-6 T05 读者信息差地图：plot_fact_events 引用 plot_facts / chapters / characters，
  // 必须在三者之前删除（events→facts，按 FK 依赖倒序）；
  // 漏列会导致 migrations 记录被清而表残留，下次 runMigrations 报 "plot_facts already exists"
  // 并整批回滚（同 recommendation_events / chapter_hooks 的历史缺陷）
  await dataSource.query('DROP TABLE IF EXISTS plot_fact_events CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_facts CASCADE');
  // W25a 剧情 §2.8–§2.10：一致性三表与伏笔两表引用 works / chapters / authors / plot_nodes，
  // 必须在父表之前删除；漏列会让 CREATE TABLE IF NOT EXISTS 跳建表、外键随父表 DROP 消失。
  await dataSource.query('DROP TABLE IF EXISTS consistency_findings CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS consistency_runs CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS consistency_ignore_stats CASCADE');
  // W1–W4 缺口 #3：忽略状态表引用 works / authors，必须在父表之前删除
  await dataSource.query('DROP TABLE IF EXISTS consistency_ignores CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_foreshadow_events CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_foreshadows CASCADE');
  // RA-3 T01 绑定表引用 works / characters / knowledge_entries，先删
  await dataSource.query('DROP TABLE IF EXISTS work_character_bindings CASCADE');
  // RA-4 T01 出场表引用 works / chapters / characters，先删
  await dataSource.query('DROP TABLE IF EXISTS chapter_character_appearances CASCADE');
  // RA-2 角色记忆载体表引用 works / characters，必须在两者之前删除
  await dataSource.query('DROP TABLE IF EXISTS character_memory_summaries CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_memory_events CASCADE');
  // RA-1 人设压缩卡引用 works / characters，必须在两者之前删除；归档冷表同构同依赖
  await dataSource.query('DROP TABLE IF EXISTS character_profile_cards_archive CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_profile_cards CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_text_anchors CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_archive_scans CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_node_character_owners CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_portability_jobs CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_ai_candidate_items CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_ai_drafts CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_avatar_assets CASCADE');
  // M3c-6 T14 角色弧光：阶段表引用弧光表，弧光表引用 works / characters，必须在两者之前删除。
  // 漏列会导致 resetTestDatabase 清掉 migrations 记录但表残留，下次 runMigrations 报
  // "character_arcs already exists" 并整批回滚（同 recommendation_events 的历史缺陷）。
  await dataSource.query('DROP TABLE IF EXISTS character_arc_stages CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_arcs CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_growth_events CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_view_nodes CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_views CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_relations CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_relation_types CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS character_aliases CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS characters CASCADE');
  // F11 多平台 Agent 协同表（先删引用表，按 FK 依赖倒序）
  await dataSource.query('DROP TABLE IF EXISTS agent_archive_outbox CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS agent_task_citations CASCADE');
  // Agent 任务浮窗 P0：事件 / 候选 / 消息引用会话，会话引用 authors / works / chapters / ai_agents，先删
  await dataSource.query('DROP TABLE IF EXISTS agent_task_events CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS agent_task_candidates CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS agent_task_messages CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS agent_task_sessions CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS role_profile_writeback_fields CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS role_profile_writebacks CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS collab_settings CASCADE');
  // Agent 项目级升级（迁移 1760400000000）新增表：role_agent_bindings 引用 ai_agents，
  // 必须在 ai_agents 之前 drop；flow_progress / agent_group_overrides 为独立表。
  // 此前遗漏导致这些表在 afterAll 后残留，进而引发全量 e2e 序列偶发 "authors already exists"。
  await dataSource.query('DROP TABLE IF EXISTS role_agent_bindings CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS agent_group_overrides CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS flow_progress CASCADE');
  // M3c-3 知识库表（先删引用表，按 FK 依赖倒序：jobs→events、entries→embeddings/links/tags/refs）
  await dataSource.query('DROP TABLE IF EXISTS knowledge_job_events CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS knowledge_jobs CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS knowledge_entry_embeddings CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS knowledge_entry_links CASCADE');
  // M3c-5 T05 标签建议表引用 knowledge_entries，必须先删
  await dataSource.query('DROP TABLE IF EXISTS knowledge_entry_tag_suggestions CASCADE');
  // W18 T01 合并建议表引用 knowledge_entries / authors，必须先删；
  // W18 T02 合并快照表引用 knowledge_merge_suggestions / authors，须在其之前删除
  await dataSource.query('DROP TABLE IF EXISTS knowledge_merge_snapshots CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS knowledge_merge_suggestions CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS knowledge_entry_tags CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS knowledge_tags CASCADE');
  // M3c-5 T02 标签重建迁移辅助表（映射与旧关联备份）
  await dataSource.query('DROP TABLE IF EXISTS knowledge_tag_v2_migration_map CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS knowledge_tag_v2_entry_tag_backup CASCADE');
  // M-Ed-6 T02 正文知识引用：引用 knowledge_entries / chapters / works / authors，
  // 必须在这些父表之前删除；漏列会让 CREATE TABLE IF NOT EXISTS 跳建表、外键随父表 DROP 消失。
  await dataSource.query('DROP TABLE IF EXISTS knowledge_text_citations CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS knowledge_work_refs CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS knowledge_entries CASCADE');
  // 工作流管理表（作者级配置：ai_workflows→authors）
  await dataSource.query('DROP TABLE IF EXISTS ai_workflows CASCADE');
  // 模型配置中心 P1 模型绑定（先删引用表：ai_model_bindings→ai_models / works / authors）
  await dataSource.query('DROP TABLE IF EXISTS ai_model_bindings CASCADE');
  // 模型配置中心 P1b cURL 连接（ai_model_connections→ai_models，先删引用表）
  await dataSource.query('DROP TABLE IF EXISTS ai_model_connections CASCADE');
  // 模型管理表（作者级选型目录：ai_models→authors）
  await dataSource.query('DROP TABLE IF EXISTS ai_models CASCADE');
  // 站点设置表（作者级：site_config→authors）
  await dataSource.query('DROP TABLE IF EXISTS site_config CASCADE');
  // M4-T2 F6 聊天室表（先删引用表，按 FK 依赖倒序）
  await dataSource.query('DROP TABLE IF EXISTS chat_room_events CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS chat_rooms CASCADE');
  // M3c 剧情表（先删引用表，按 FK 依赖倒序）
  await dataSource.query('DROP TABLE IF EXISTS plot_generation_drafts CASCADE');
  // W17 分叉引用 derivation_sessions / derivation_steps / plot_nodes，必须先删
  await dataSource.query('DROP TABLE IF EXISTS plot_derive_forks CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS derivation_candidates CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS derivation_steps CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS derivation_sessions CASCADE');
  // M3c-4 剧情增强表（先删引用表，按 FK 依赖倒序：锚点→版本→分支，均在 plot_nodes 之前）
  await dataSource.query('DROP TABLE IF EXISTS plot_node_text_anchors CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_versions CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_branches CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_links CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_nodes CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_groups CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS plot_trees CASCADE');
  // M3b Agent 配置与管理表（先删引用表，按 FK 依赖倒序：knowledge_tool_bindings→ai_tools→ai_agents）
  await dataSource.query('DROP TABLE IF EXISTS knowledge_tool_bindings CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS ai_tools CASCADE');
  // M4-T5 版本历史表（agent_version 引用 ai_agents，必须先删）
  await dataSource.query('DROP TABLE IF EXISTS agent_version CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS ai_agents CASCADE');
  // M4-T11 旧数据 ID 映射表（独立表，无引用者，任意顺序）
  await dataSource.query('DROP TABLE IF EXISTS legacy_id_map CASCADE');
  // M3a AI 创作基座表（先删引用表，按 FK 依赖倒序）
  await dataSource.query('DROP TABLE IF EXISTS ai_task_events CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS ai_tasks CASCADE');
  // M2 变更协作表（先删引用表，按 FK 依赖倒序）
  await dataSource.query('DROP TABLE IF EXISTS audit_logs CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS notifications CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS todos CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS comment_threads CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS version_snapshots CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS revision_sets CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS chapter_changes CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS chapters CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS volumes CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS works CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS sessions CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS authors CASCADE');
  await dataSource.query('DROP TABLE IF EXISTS migrations CASCADE');
}

export async function resetTestDatabase(dataSource: DataSource): Promise<void> {
  if (!dataSource.isInitialized) await dataSource.initialize();
  await dropWritingAndAuthTables(dataSource);
  await dataSource.runMigrations();
}

export async function clearAuthTables(dataSource: DataSource): Promise<void> {
  assertTestDataSource(dataSource);
  // 显式列出全部可变表并一次性 TRUNCATE，避免「TRUNCATE authors/works CASCADE」沿 FK 链
  // 隐式清空漏网表；character_relation_types 是迁移种子数据，不随用例清空。
  // ai_tools / ai_agents 显式列入，避免 CASCADE（authors→ai_agents→ai_tools）递归清空全局工具种子。
  // TRUNCATE 列表必须覆盖 dropWritingAndAuthTables 的全部可变表，否则 TRUNCATE 化的
  // 文件收尾会残留上一轮数据。character_profile_cards（含归档冷表）与两张 M3c-5 T02 标签重建辅助表
  // 此前只在 DROP 列表里，这里补齐（character_relation_types 是迁移种子，故意保留）。
  await dataSource.query(
    'TRUNCATE TABLE agent_task_events, agent_task_candidates, agent_task_messages, agent_task_sessions, knowledge_tool_bindings, ai_tools, ai_agents, agent_version, ai_workflows, ai_models, ai_model_connections, ai_model_bindings, site_config, ai_task_events, ai_tasks, audit_logs, notifications, todos, comment_threads, version_snapshots, revision_sets, chapter_changes, chapters, volumes, works, sessions, authors, legacy_id_map, agent_archive_outbox, agent_task_citations, role_profile_writeback_fields, role_profile_writebacks, collab_settings, role_agent_bindings, agent_group_overrides, flow_progress, knowledge_job_events, knowledge_jobs, knowledge_entry_embeddings, knowledge_entry_links, knowledge_merge_snapshots, knowledge_merge_suggestions, knowledge_entry_tag_suggestions, knowledge_entry_tags, knowledge_tags, knowledge_tag_v2_migration_map, knowledge_tag_v2_entry_tag_backup, knowledge_work_refs, knowledge_text_citations, knowledge_entries, chat_room_events, chat_rooms, plot_generation_drafts, plot_derive_forks, derivation_candidates, derivation_steps, derivation_sessions, plot_node_text_anchors, plot_versions, plot_branches, plot_links, plot_nodes, plot_groups, plot_trees, plot_node_character_owners, character_profile_cards, character_profile_cards_archive, character_memory_events, character_memory_summaries, character_text_anchors, character_archive_scans, character_portability_jobs, character_ai_candidate_items, character_ai_drafts, character_avatar_assets, character_growth_events, character_view_nodes, character_views, character_relations, characters, character_aliases, duet_groups, recommendation_events, recommendation_feedback, chapter_hooks, reader_feedback_links, plot_facts, plot_fact_events, plot_foreshadows, plot_foreshadow_events, consistency_runs, consistency_findings, consistency_ignore_stats, consistency_ignores, work_character_bindings, chapter_character_appearances RESTART IDENTITY CASCADE'
  );
  // 重新预置全局权威工具（与迁移种子一致，幂等），保证每个用例工具清单可用。
  await dataSource.query(`
    INSERT INTO ai_tools (id, tool_id, name, description, enabled)
    VALUES
      (gen_random_uuid(), 'continue', '续写', '延续当前章节内容', true),
      (gen_random_uuid(), 'polish', '润色', '优化语句与表达', true),
      (gen_random_uuid(), 'expand', '扩写', '丰富细节与描写', true),
      (gen_random_uuid(), 'rewrite', '改写', '重写指定段落', true),
      (gen_random_uuid(), 'plot_derivation', '剧情推衍', '基于剧情节点推衍下一步走向', true),
      (gen_random_uuid(), 'plot_generate', '剧情结构生成', '从大纲或正文生成剧情树草稿', true),
      (gen_random_uuid(), 'character_extract', '角色关系抽取', '从章节或作品文本中抽取角色与关系候选', true),
      (gen_random_uuid(), 'character_growth_extract', '成长事件抽取', '从章节或作品文本中抽取角色成长事件候选', true),
      (gen_random_uuid(), 'character_avatar_generate', '角色头像生成', '根据角色档案生成头像资产', true),
      (gen_random_uuid(), 'character_map_generate', 'AI建图', '基于已入库角色生成关系边', true),
      (gen_random_uuid(), 'kb.type_detect', '类型判定', '入库前判定知识条目类型', true),
      (gen_random_uuid(), 'kb.structure', '结构化拆分', '将知识条目原文拆分为结构化字段', true),
      (gen_random_uuid(), 'kb.auto_tag', '自动打标', '为知识条目生成标签建议（默认只建议不写库）', true),
      (gen_random_uuid(), 'kb.link_suggest', '关联建议', '为知识条目生成跨条目关联建议（不自动建边，须 apply）', true),
      (gen_random_uuid(), 'kb.consistency_check', '一致性巡检', '对指定条目输出只读一致性报告（不修改条目）', true)
    ON CONFLICT (tool_id) DO NOTHING
  `);
}

export async function destroyTestDatabase(dataSource: DataSource): Promise<void> {
  if (!dataSource.isInitialized) return;
  // 文件收尾走 TRUNCATE 而非 DROP：保留 schema 与 migrations 表，
  // 使下一个文件的 runMigrations() 因迁移历史仍在而变成 no-op（只查一次 migrations 表）。
  // 原先 DROP 会连 migrations 一起清空，导致每个文件都全量重跑 88 张表 + 种子（environment 耗时大头）。
  // dropWritingAndAuthTables / resetTestDatabase 仍保留给需要真实 drop+migrate 周期的用例
  // （legacy-verify、migrate-legacy-data 在测旧数据迁移；database.e2e 等断言重置行为）。
  await clearAuthTables(dataSource);
  await dataSource.destroy();
}
