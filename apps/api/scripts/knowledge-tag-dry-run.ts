// ============================================================================
// M3c-5 知识库增强 · T01 标签迁移 dry-run
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/03-任务规划.md T01
//      docs/01-产品与设计/知识库强化设计.md §4.2 / §10.3
// 产出：
//   1. 六项指标（旧标签数、作者域/作品域数、作者域去重、关联重写冲突、系统标签缺口、备份与回滚）
//   2. knowledge_tags_backup_<时间戳> 备份表
//   3. Markdown 报告（--out）与回滚 SQL（--rollback-out）
// 用法（在 apps/api 下）：
//   npx tsx scripts/knowledge-tag-dry-run.ts --out ../../docs/04-功能交付档案/M3c-5-知识库增强/05-迁移dry-run报告.md \
//     --rollback-out ../../docs/04-功能交付档案/M3c-5-知识库增强/05-迁移回滚.sql
// 环境：TEST_DATABASE_URL 优先，其次 DATABASE_URL；库名必须以 _test 结尾（除非 --allow-non-test）
// 说明：本脚本只读业务表，唯一写入是备份表；不改动任何标签与关联。
// ============================================================================

import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { config } from 'dotenv';
import { Client } from 'pg';

config({ path: resolve(__dirname, '../../../.env') });

// 系统预置词表（与 docs/02-技术与架构/knowledge-prompts/tagDictionary.ts SYSTEM_TAG_SEEDS 对齐；
// T06 移植词典后应改为引用 API 侧常量，避免两处维护）
const SYSTEM_TAG_NAMES = [
  '玄幻', '仙侠', '都市', '科幻', '历史', '军事', '游戏', '悬疑', '言情', '奇幻',
  '反转', '救赎', '穿越', '重生', '系统', '权谋', '甜宠', '虐心', '群像', '单女主', '单男主',
  '三幕结构', '英雄之旅', '伏笔', '悬念', '对话', '环境描写', '节奏', '视角',
  '燃', '压抑', '治愈', '荒诞', '浪漫', '紧张', '幽默',
  '可引用', '待拆解', '灵感源', '对标', '核心设定', '已归档'
];

type Args = {
  url?: string;
  out?: string;
  rollbackOut?: string;
  allowNonTest: boolean;
};

function parseArgs(argv: string[]): Args {
  const args: Args = { allowNonTest: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url') args.url = argv[i + 1], (i += 1);
    else if (arg.startsWith('--url=')) args.url = arg.slice('--url='.length);
    else if (arg === '--out') args.out = argv[i + 1], (i += 1);
    else if (arg.startsWith('--out=')) args.out = arg.slice('--out='.length);
    else if (arg === '--rollback-out') args.rollbackOut = argv[i + 1], (i += 1);
    else if (arg.startsWith('--rollback-out=')) args.rollbackOut = arg.slice('--rollback-out='.length);
    else if (arg === '--allow-non-test') args.allowNonTest = true;
  }
  return args;
}

function normalizeKey(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase();
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function timestamp(): string {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

type CountRow = { count: string };
type DomainRow = { author_count: string; work_count: string; work_missing_work_id: string };
type SystemGapRow = { owner_id: string; missing: string };
type DuplicateRow = { owner_id: string; name_key: string; count: string };

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const url = args.url ?? process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error('缺少 TEST_DATABASE_URL / DATABASE_URL，或用 --url 指定');

  const database = new URL(url).pathname.replace(/^\//, '');
  if (!args.allowNonTest && !database.endsWith('_test')) {
    throw new Error(`dry-run 只允许在测试/备份库执行（库名需以 _test 结尾）：${database}`);
  }

  const client = new Client({ connectionString: url });
  await client.connect();

  try {
    const exists: CountRow[] = (
      await client.query(
        `SELECT count(*)::text AS count FROM information_schema.tables
          WHERE table_schema='public' AND table_name IN ('knowledge_tags','knowledge_entry_tags')`
      )
    ).rows;
    if (Number(exists[0]?.count ?? 0) < 2) {
      throw new Error('未找到 knowledge_tags / knowledge_entry_tags，请先在目标库执行迁移');
    }

    const seedKeys = SYSTEM_TAG_NAMES.map(normalizeKey);

    const totalTags = Number(
      (await client.query('SELECT count(*)::text AS count FROM knowledge_tags')).rows[0].count
    );

    const backupTable = `knowledge_tags_backup_${timestamp()}`;
    await client.query(`CREATE TABLE "${backupTable}" AS TABLE knowledge_tags`);
    const backupCount = Number(
      (await client.query(`SELECT count(*)::text AS count FROM "${backupTable}"`)).rows[0].count
    );

    const classification = `
      WITH classified AS (
        SELECT t.id, t.owner_id, t.work_id, t.name_key,
          CASE
            WHEN t.library_scope = 'global' THEN 'author'
            WHEN t.library_scope = 'work' AND t.name_key = ANY($1::text[]) THEN 'author'
            ELSE 'work'
          END AS new_scope
        FROM knowledge_tags t
      )`;

    const domain = (
      await client.query<DomainRow>(
        `${classification},
        agg AS (
          SELECT
            count(*) FILTER (WHERE new_scope='author')::text AS author_count,
            count(*) FILTER (WHERE new_scope='work')::text AS work_count,
            count(*) FILTER (WHERE new_scope='work' AND work_id IS NULL)::text AS work_missing_work_id
          FROM classified
        )
        SELECT * FROM agg`,
        [seedKeys]
      )
    ).rows[0];
    const authorCount = Number(domain.author_count);
    const workCount = Number(domain.work_count);
    const workMissingWorkId = Number(domain.work_missing_work_id);

    const authorDistinct = Number(
      (
        await client.query<CountRow>(
          `${classification}
          SELECT count(*)::text AS count FROM (
            SELECT DISTINCT owner_id, name_key FROM classified WHERE new_scope='author'
          ) d`,
          [seedKeys]
        )
      ).rows[0].count
    );
    const authorDeduped = authorCount - authorDistinct;

    const duplicateGroups = (
      await client.query<DuplicateRow>(
        `${classification}
        SELECT owner_id, name_key, count(*)::text AS count
        FROM classified WHERE new_scope='author'
        GROUP BY owner_id, name_key HAVING count(*) > 1
        ORDER BY count(*) DESC, name_key
        LIMIT 20`,
        [seedKeys]
      )
    ).rows;

    const rewrite = (
      await client.query<{ joined: string; distinct_pairs: string }>(
        `${classification},
        mapped AS (
          SELECT et.entry_id,
            CASE WHEN c.new_scope='author'
              THEN 'A|' || c.owner_id::text || '|' || c.name_key
              ELSE 'W|' || c.work_id::text || '|' || c.name_key
            END AS new_key
          FROM knowledge_entry_tags et
          JOIN classified c ON c.id = et.tag_id
        )
        SELECT count(*)::text AS joined,
               count(DISTINCT (entry_id, new_key))::text AS distinct_pairs
        FROM mapped`,
        [seedKeys]
      )
    ).rows[0];
    const joinedCount = Number(rewrite.joined);
    const conflictCount = joinedCount - Number(rewrite.distinct_pairs);

    const totalAssociations = Number(
      (await client.query('SELECT count(*)::text AS count FROM knowledge_entry_tags')).rows[0].count
    );
    const orphanAssociations = totalAssociations - joinedCount;

    const systemGaps = (
      await client.query<SystemGapRow>(
        `SELECT o.owner_id, count(*)::text AS missing
           FROM (SELECT DISTINCT owner_id FROM knowledge_tags) o
           CROSS JOIN unnest($1::text[]) AS seed(slug)
          WHERE NOT EXISTS (
            SELECT 1 FROM knowledge_tags t
             WHERE t.owner_id = o.owner_id
               AND t.name_key = seed.slug
               AND (t.library_scope = 'global' OR t.name_key = ANY($1::text[]))
          )
          GROUP BY o.owner_id
          ORDER BY count(*) DESC`,
        [seedKeys]
      )
    ).rows;
    const systemGapTotal = systemGaps.reduce((sum, row) => sum + Number(row.missing), 0);
    const owners = Number(
      (await client.query<CountRow>('SELECT count(DISTINCT owner_id)::text AS count FROM knowledge_tags')).rows[0].count
    );

    const checks = [
      { name: '旧标签总数', value: `${totalTags}`, pass: true, note: '与新表总数差异应在报告中逐条解释' },
      { name: '作者域 / 作品域数量', value: `${authorCount} / ${workCount}`, pass: workMissingWorkId === 0, note: `work 作用域缺 work_id：${workMissingWorkId}` },
      { name: '作者域去重数', value: `${authorDeduped}（原 ${authorCount} → 去重后 ${authorDistinct}）`, pass: true, note: '合并来源应为系统词表命中；见重复分组' },
      { name: '关联重写冲突数', value: `${conflictCount}（关联 ${joinedCount} → 去重后 ${joinedCount - conflictCount}）`, pass: orphanAssociations === 0, note: `孤立关联：${orphanAssociations}` },
      { name: '系统标签缺口', value: `${systemGapTotal}（作者 ${owners} × 词表 ${SYSTEM_TAG_NAMES.length}，已有覆盖见明细）`, pass: true, note: '迁移步骤 8 补齐；迁移后应为 0，需复核' },
      { name: '备份与回滚', value: `${backupTable}：${backupCount} 行`, pass: backupCount === totalTags, note: backupCount === totalTags ? '备份行数与旧表一致' : '备份行数与旧表不一致' }
    ];
    const failed = checks.filter((check) => !check.pass);

    const now = new Date().toISOString();
    const lines: string[] = [
      '# 标签迁移 dry-run 报告（M3c-5 · T01）',
      '',
      `> 生成时间：${now}`,
      `> 目标库：${database}`,
      `> 脚本：apps/api/scripts/knowledge-tag-dry-run.ts`,
      `> 备份表：${backupTable}`,
      '',
      '## 一、六项指标',
      '',
      '| # | 检查 | 结果 | 结论 | 说明 |',
      '| --- | --- | --- | --- | --- |',
      ...checks.map((check, index) => `| ${index + 1} | ${check.name} | ${check.value} | ${check.pass ? 'PASS' : 'FAIL'} | ${check.note} |`),
      '',
      '## 二、作者域重复分组（Top 20）',
      '',
      duplicateGroups.length === 0
        ? '无重复分组。'
        : ['| owner_id | name_key | 条数 |', '| --- | --- | --- |', ...duplicateGroups.map((row) => `| ${row.owner_id} | ${row.name_key} | ${row.count} |`)].join('\n'),
      '',
      '## 三、系统标签缺口（按作者）',
      '',
      systemGaps.length === 0
        ? '无缺口。'
        : ['| owner_id | 缺失数 |', '| --- | --- |', ...systemGaps.slice(0, 20).map((row) => `| ${row.owner_id} | ${row.missing} |`)].join('\n'),
      '',
      '## 四、结论',
      '',
      failed.length === 0
        ? '六项指标均通过（系统标签缺口按迁移步骤 8 补齐，迁移后需复核为 0）。'
        : `存在 ${failed.length} 项未通过：${failed.map((check) => check.name).join('、')}。`,
      '',
      '> 本报告只读业务表，唯一写入为备份表；未执行任何迁移。',
      ''
    ];

    const report = lines.join('\n');
    if (args.out) {
      writeFileSync(resolve(process.cwd(), args.out), report, 'utf8');
      console.log(`report written: ${args.out}`);
    } else {
      console.log(report);
    }

    if (args.rollbackOut) {
      const rollback = [
        `-- M3c-5 标签迁移回滚（T01 dry-run 生成，${now}）`,
        `-- 备份表：${backupTable}（${backupCount} 行）`,
        '-- 注意：完整回滚还需执行 T02 迁移的 down() 以把 knowledge_entry_tags.tag_id 反向映射；',
        '--       本脚本仅负责恢复 knowledge_tags 表结构与数据。',
        'BEGIN;',
        `DROP TABLE IF EXISTS knowledge_tags CASCADE;`,
        `ALTER TABLE "${backupTable}" RENAME TO knowledge_tags;`,
        'COMMIT;',
        ''
      ].join('\n');
      writeFileSync(resolve(process.cwd(), args.rollbackOut), rollback, 'utf8');
      console.log(`rollback script written: ${args.rollbackOut}`);
    }

    console.log(
      JSON.stringify(
        {
          database,
          totalTags,
          authorCount,
          workCount,
          authorDeduped,
          conflictCount,
          orphanAssociations,
          systemGapTotal,
          backupTable,
          backupCount,
          passed: failed.length === 0
        },
        null,
        2
      )
    );

    if (failed.length > 0) process.exitCode = 1;
  } finally {
    await client.end();
  }
}

void main().catch((error) => {
  console.error(`[dry-run] failed: ${(error as Error).message}`);
  process.exitCode = 1;
});
