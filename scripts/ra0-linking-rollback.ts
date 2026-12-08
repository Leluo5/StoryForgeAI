// ============================================================================
// RA-0 T08：关闭角色档案双层模型 —— linked 行回滚快照脚本（tsx 直跑、可重复执行）
//
// 对应技术方案《角色档案双层模型与身份映射技术方案》§7.3 回滚三步：
//   1. 关闭 CHARACTER_PROFILE_LINKING（部署侧 env 配置，本脚本不改配置），
//      读取回到现有列；新列保留但不再使用；
//   2. 本脚本执行写路由回滚：linked 行先把合并结果按列长截断后快照回现有列，
//      再切 profile_mode='detached'；全局档案（knowledge_entries）保留完整原文，
//      不丢用户输入；
//   3. 删除新列只在确认无 linked 行后另行执行（本脚本不做删列）。
//
// 运行（PowerShell，cwd=StoryForgeAI；环境变量按需指向目标库）：
//   $env:DATABASE_URL='postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_test'
//   $env:REDIS_URL='redis://127.0.0.1:6380'; $env:NODE_ENV='test'
//   pnpm --filter @storyforge/api exec tsx ../../scripts/ra0-linking-rollback.ts --dry-run
//   pnpm --filter @storyforge/api exec tsx ../../scripts/ra0-linking-rollback.ts            # 全量执行
//   pnpm --filter @storyforge/api exec tsx ../../scripts/ra0-linking-rollback.ts --work <workId>
//
// 参数：
//   --work <workId>   只处理指定作品的 linked 行（缺省：处理全部 linked 行）
//   --dry-run         只打印将要变更的行与合并快照，不写库
//
// 语义与取舍（与技术方案 §7.3 对齐）：
//   - 快照列映射按 character.entity.ts 列长截断：
//       identity→varchar(80)、personality→varchar(2000)、experience→text（不截断）、
//       age→integer、gender→varchar(16)、age_band→varchar(40)、
//       country_region/faith/faction/race/occupation→varchar(80)、
//       attributes→jsonb（无列长限制，覆盖层值原样快照）。
//     resolver 已按 ADR-0004 决策 8 截断 identity 80 / personality 2000；
//     脚本侧再按列长兜底截断（覆盖层可能带入超长 gender/age_band 等）。
//   - aliases 并集不写入别名列：回滚不新增别名行（避免回滚产生新数据），
//     别名列保留现状；开关关闭后读取自然回落到现有列与既有别名。
//   - source_character_id / profile_overrides / profile_linked_at 处理：
//       * profile_overrides、profile_linked_at 保留原值不清空（detached 读取忽略
//         这两列，保留便于重新链接与审计）；
//       * source_character_id 必须置 NULL —— 技术方案 §4.1 与迁移定义了 CHECK
//         ck_characters_profile_mode：CHECK ((profile_mode='detached' AND
//         source_character_id IS NULL) OR profile_mode='linked')，detached 行
//         不允许保留来源 id，与"保留原值"指令冲突，本脚本以库约束为准；
//         原值逐行打印在摘要（source=…）中留痕，如需在 detached 行长期保留来源，
//         须先改约束或加审计列（超出本脚本范围，需同步更新技术方案 §7.3）。
//   - knowledge_entries（全局档案）不动，原文完整保留。
//   - 扩展字段（background/appearance/speech_style/arc/abilities/key_quotes/notes）
//     在 characters 表无对应列，不落列；原文仍在全局档案中。
//   - name 不参与合并（ADR-0004 决策 7：全局改名不扇出），快照不改名。
//   - 全程在单个数据库事务内执行；--dry-run 只读。幂等：处理后无 linked 行，
//     重跑输出 linked=0 并正常退出（exit 0）。
// ============================================================================
import { In } from 'typeorm';
import type { EntityManager, FindOptionsWhere, QueryDeepPartialEntity } from 'typeorm';
import { CharacterProfileResolver } from '../apps/api/src/character/character-profile.resolver';
import { env } from '../apps/api/src/config/env';
import { createDataSource } from '../apps/api/src/database/data-source';
import { CharacterAliasEntity } from '../apps/api/src/database/character-alias.entity';
import { CharacterEntity } from '../apps/api/src/database/character.entity';
import { WorkEntity } from '../apps/api/src/database/work.entity';

type ColumnKind = 'varchar' | 'text' | 'integer' | 'jsonb';

interface SnapshotColumnSpec {
  kind: ColumnKind;
  /** varchar 列长（来自 character.entity.ts）；text/jsonb/integer 不适用 */
  max?: number;
  /** 列是否可空；非空列不接受 merged 里的 null */
  nullable: boolean;
}

/** 合并视图 → characters 现有列的快照映射（列长与 character.entity.ts 逐一对应） */
const SNAPSHOT_COLUMNS: Record<string, SnapshotColumnSpec> = {
  identity: { kind: 'varchar', max: 80, nullable: true },
  personality: { kind: 'varchar', max: 2000, nullable: false },
  experience: { kind: 'text', nullable: false },
  age: { kind: 'integer', nullable: true },
  gender: { kind: 'varchar', max: 16, nullable: true },
  country_region: { kind: 'varchar', max: 80, nullable: true },
  faith: { kind: 'varchar', max: 80, nullable: true },
  faction: { kind: 'varchar', max: 80, nullable: true },
  race: { kind: 'varchar', max: 80, nullable: true },
  occupation: { kind: 'varchar', max: 80, nullable: true },
  age_band: { kind: 'varchar', max: 40, nullable: true },
  // jsonb 无列长限制：覆盖层对 attributes 的改动原样快照回列
  attributes: { kind: 'jsonb', nullable: false }
};

/** 与 CharacterProfileResolver.EXTENSION_KEYS 一致：全局档案扩展字段，characters 表无列，不落列 */
const EXTENSION_KEYS = [
  'background',
  'appearance',
  'speech_style',
  'arc',
  'abilities',
  'key_quotes',
  'notes'
] as const;

/** 逐行摘要最多打印条数，超出部分只汇总数 */
const MAX_ROW_LOG = 20;

interface Options {
  workId: string | null;
  dryRun: boolean;
}

interface RowSummary {
  id: string;
  name: string;
  workId: string;
  /** 原 source_character_id（切 detached 时因 CHECK 约束置 NULL，此处留痕） */
  sourceCharacterId: string | null;
  /** 实际发生变化、将写回的列 */
  snapshotColumns: string[];
  /** resolver 侧已发生的截断（ADR-0004 决策 8：identity 80 / personality 2000 / aliases 10） */
  resolverTruncated: string[];
  /** 被脚本按列长截断的列 */
  truncatedColumns: string[];
  /** 行内跳过项（类型不符、aliases 不落列等） */
  skipped: string[];
}

interface RollbackStats {
  linkedBefore: number;
  worksProcessed: number;
  worksMissing: string[];
  rowsSwitched: number;
  rowsSnapshotChanged: number;
  rowsSkipped: number;
  /** 因 ck_characters_profile_mode 约束而置 NULL 的 source_character_id 行数 */
  rowsSourceCleared: number;
  aliasMergedRows: number;
  extensionKeysSeen: Set<string>;
  summaries: RowSummary[];
}

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function parseArgs(argv: string[]): Options {
  let workId: string | null = null;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--work') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--work 需要跟随 <workId>');
      workId = value;
      i += 1;
    } else {
      throw new Error(`未知参数：${arg ?? ''}（支持 --work <workId>、--dry-run）`);
    }
  }
  return { workId, dryRun };
}

type PrepareResult =
  | { ok: true; value: string | number | null | unknown[]; truncated: boolean }
  | { ok: false; reason: string };

/** 按列定义整理合并值：类型校验 + varchar 截断；非空列拒 null */
function prepareSnapshotValue(spec: SnapshotColumnSpec, value: unknown): PrepareResult {
  if (value === null) {
    return spec.nullable
      ? { ok: true, value: null, truncated: false }
      : { ok: false, reason: 'null(非空列)' };
  }
  if (value === undefined) return { ok: false, reason: 'undefined' };
  switch (spec.kind) {
    case 'varchar': {
      if (typeof value !== 'string') return { ok: false, reason: `${typeof value}≠string` };
      const max = spec.max ?? Number.MAX_SAFE_INTEGER;
      const out = value.length > max ? value.slice(0, max) : value;
      return { ok: true, value: out, truncated: out.length < value.length };
    }
    case 'text':
      return typeof value === 'string'
        ? { ok: true, value, truncated: false }
        : { ok: false, reason: `${typeof value}≠string` };
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
        ? { ok: true, value, truncated: false }
        : { ok: false, reason: '非整数' };
    case 'jsonb':
      return Array.isArray(value)
        ? { ok: true, value, truncated: false }
        : { ok: false, reason: '非数组' };
  }
}

/** 简单值相等判断（jsonb 用序列化比较，列值均来自同一实体行） */
function sameValue(current: unknown, next: unknown): boolean {
  return JSON.stringify(current ?? null) === JSON.stringify(next ?? null);
}

async function processWorkGroup(
  em: EntityManager,
  resolver: CharacterProfileResolver,
  work: WorkEntity,
  characters: CharacterEntity[],
  aliasesById: Map<string, CharacterAliasEntity[]>,
  options: Options,
  stats: RollbackStats
): Promise<void> {
  const resolutions = await resolver.resolve(
    work.author_id,
    work.id,
    characters,
    aliasesById,
    em
  );

  for (const character of characters) {
    const resolution = resolutions.get(character.id);
    const merged = (resolution?.merged ?? {}) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    const snapshotColumns: string[] = [];
    const truncatedColumns: string[] = [];
    const skipped: string[] = [];

    for (const [column, spec] of Object.entries(SNAPSHOT_COLUMNS)) {
      if (!hasOwn(merged, column)) continue;
      const prepared = prepareSnapshotValue(spec, merged[column]);
      if (!prepared.ok) {
        skipped.push(`${column}:${prepared.reason}`);
        continue;
      }
      if (prepared.truncated) truncatedColumns.push(column);
      const current = (character as unknown as Record<string, unknown>)[column];
      if (!sameValue(current, prepared.value)) {
        patch[column] = prepared.value;
        snapshotColumns.push(column);
      }
    }

    // aliases 并集不写入别名列：回滚不新增别名行，别名列保留现状
    if (hasOwn(merged, 'aliases')) {
      const list = Array.isArray(merged.aliases) ? merged.aliases.length : 0;
      skipped.push(`aliases×${list}(不新增别名行)`);
      stats.aliasMergedRows += 1;
    }
    // 扩展字段在 characters 表无列：不落列，原文保留在 knowledge_entries
    for (const key of EXTENSION_KEYS) {
      if (hasOwn(merged, key)) stats.extensionKeysSeen.add(key);
    }

    // profile_overrides / profile_linked_at 不进 patch：detached 读取忽略这两列，
    // 保留原值便于重新链接与审计。
    // source_character_id：CHECK ck_characters_profile_mode 要求 detached 行必须为
    // NULL，与"保留原值"冲突，以库约束为准置 NULL，原值留在摘要 source=… 留痕。
    patch.profile_mode = 'detached';
    if (character.source_character_id !== null) {
      patch.source_character_id = null;
      stats.rowsSourceCleared += 1;
    }
    if (!options.dryRun) {
      await em.update(
        CharacterEntity,
        { id: character.id },
        patch as unknown as QueryDeepPartialEntity<CharacterEntity>
      );
    }
    stats.rowsSwitched += 1;
    if (snapshotColumns.length > 0) stats.rowsSnapshotChanged += 1;
    stats.summaries.push({
      id: character.id,
      name: character.name,
      workId: character.work_id,
      sourceCharacterId: character.source_character_id,
      snapshotColumns,
      resolverTruncated: resolution?.profile_source.truncated_fields ?? [],
      truncatedColumns,
      skipped
    });
  }
}

async function runRollback(
  dataSource: ReturnType<typeof createDataSource>,
  options: Options
): Promise<RollbackStats> {
  return dataSource.transaction(async (em) => {
    const where: FindOptionsWhere<CharacterEntity> = { profile_mode: 'linked' };
    if (options.workId) where.work_id = options.workId;
    const linked = await em.getRepository(CharacterEntity).find({
      where,
      order: { work_id: 'ASC', id: 'ASC' }
    });

    const stats: RollbackStats = {
      linkedBefore: linked.length,
      worksProcessed: 0,
      worksMissing: [],
      rowsSwitched: 0,
      rowsSnapshotChanged: 0,
      rowsSkipped: 0,
      rowsSourceCleared: 0,
      aliasMergedRows: 0,
      extensionKeysSeen: new Set<string>(),
      summaries: []
    };
    if (linked.length === 0) return stats;

    // resolver 按 owner_id=authorId 查全局档案：linked 行按作品分组，取作品作者
    const workIds = Array.from(new Set(linked.map((character) => character.work_id)));
    const works = await em.getRepository(WorkEntity).find({ where: { id: In(workIds) } });
    const workById = new Map(works.map((work) => [work.id, work]));
    stats.worksMissing = workIds.filter((id) => !workById.has(id));

    // aliasesById：resolver 需要角色现有别名以计算并集（即使 aliases 不落列，
    // 截断标记与合并上下文也要基于真实别名）
    const characterIds = linked.map((character) => character.id);
    const aliasRows = await em.getRepository(CharacterAliasEntity).find({
      where: { character_id: In(characterIds) }
    });
    const aliasesById = new Map<string, CharacterAliasEntity[]>();
    for (const row of aliasRows) {
      const list = aliasesById.get(row.character_id);
      if (list) list.push(row);
      else aliasesById.set(row.character_id, [row]);
    }

    const resolver = new CharacterProfileResolver(dataSource);
    const byWork = new Map<string, CharacterEntity[]>();
    for (const character of linked) {
      const list = byWork.get(character.work_id);
      if (list) list.push(character);
      else byWork.set(character.work_id, [character]);
    }

    for (const [workId, characters] of byWork) {
      const work = workById.get(workId);
      if (!work) {
        // 作品行缺失（理论上有外键约束，防御处理）：不切换、不快照，只记警告
        stats.worksMissing.push(workId);
        stats.rowsSkipped += characters.length;
        console.warn(`[ra0-linking-rollback] 警告：作品 ${workId} 不存在，跳过 ${characters.length} 行`);
        continue;
      }
      await processWorkGroup(em, resolver, work, characters, aliasesById, options, stats);
      stats.worksProcessed += 1;
    }
    return stats;
  });
}

function printRowSummaries(stats: RollbackStats, dryRun: boolean): void {
  const shown = stats.summaries.slice(0, MAX_ROW_LOG);
  shown.forEach((row, index) => {
    const parts: string[] = [];
    parts.push(
      row.snapshotColumns.length > 0
        ? `快照: ${row.snapshotColumns.join(', ')}`
        : '快照: 无变化(仅切模式)'
    );
    if (row.resolverTruncated.length > 0) {
      parts.push(`解析截断: ${row.resolverTruncated.join(', ')}`);
    }
    if (row.truncatedColumns.length > 0) {
      parts.push(`截断: ${row.truncatedColumns.join(', ')}`);
    }
    if (row.skipped.length > 0) parts.push(`跳过: ${row.skipped.join('; ')}`);
    console.log(
      `  [${index + 1}/${stats.summaries.length}] id=${row.id} name=${row.name} ` +
        `work=${row.workId} source=${row.sourceCharacterId ?? 'null'} | ${parts.join(' | ')} → ${dryRun ? 'detached(dry-run 未写)' : 'detached'}`
    );
  });
  if (stats.summaries.length > shown.length) {
    console.log(
      `  … 其余 ${stats.summaries.length - shown.length} 行省略（明细汇总见下方计数）`
    );
  }
}

async function main(): Promise<number> {
  let options: Options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[ra0-linking-rollback] ${(error as Error).message}`);
    return 1;
  }

  const originalFlag = env.CHARACTER_PROFILE_LINKING;
  const dataSource = createDataSource(process.env.DATABASE_URL);
  try {
    // 临时打开读取开关：resolver 需要合并视图才能得到 merged；脚本结束恢复原值
    env.CHARACTER_PROFILE_LINKING = true;
    await dataSource.initialize();

    console.log('=== RA-0 T08 关闭角色档案双层模型 · linked 行回滚快照 ===');
    console.log(
      `mode=${options.dryRun ? 'DRY-RUN(不写库)' : 'EXECUTE'} work=${options.workId ?? '全部'} ` +
        `CHARACTER_PROFILE_LINKING(临时)=true（结束恢复原值=${originalFlag}）`
    );

    const stats = await runRollback(dataSource, options);
    console.log(
      `[before] linked=${stats.linkedBefore}（作品数=${new Set(stats.summaries.map((row) => row.workId)).size || stats.worksProcessed}，缺作品=${stats.worksMissing.length}）`
    );
    if (stats.linkedBefore === 0) {
      console.log('[after ] linked=0：无 linked 行，正常退出（无需变更）');
      return 0;
    }

    printRowSummaries(stats, options.dryRun);

    let linkedAfter: number;
    if (options.dryRun) {
      linkedAfter = stats.linkedBefore - stats.rowsSwitched;
      console.log(
        `[after ] linked=${linkedAfter}（dry-run：未写库；执行后预计为 0）| ` +
          `快照写回行=${stats.rowsSnapshotChanged} | 切换 detached=${stats.rowsSwitched} | ` +
          `source 置 NULL=${stats.rowsSourceCleared} | 跳过=${stats.rowsSkipped}`
      );
    } else {
      const afterWhere: FindOptionsWhere<CharacterEntity> = { profile_mode: 'linked' };
      if (options.workId) afterWhere.work_id = options.workId;
      linkedAfter = await dataSource
        .getRepository(CharacterEntity)
        .count({ where: afterWhere });
      console.log(
        `[after ] linked=${linkedAfter} | 快照写回行=${stats.rowsSnapshotChanged} | ` +
          `切换 detached=${stats.rowsSwitched} | source 置 NULL=${stats.rowsSourceCleared} | 跳过=${stats.rowsSkipped}`
      );
    }

    const notes: string[] = [];
    notes.push(`aliases 不落列行数=${stats.aliasMergedRows}`);
    if (stats.extensionKeysSeen.size > 0) {
      notes.push(`扩展字段不落列=${Array.from(stats.extensionKeysSeen).join('/')}`);
    }
    notes.push(
      'profile_overrides/profile_linked_at 保留原值；source_character_id 因 ck_characters_profile_mode 约束置 NULL（原值见行摘要）'
    );
    notes.push('knowledge_entries 不动');
    if (stats.worksMissing.length > 0) notes.push(`缺作品=${stats.worksMissing.join(',')}`);
    console.log(`notes: ${notes.join('；')}`);
    return 0;
  } catch (error) {
    console.error('[ra0-linking-rollback] 失败：', error);
    return 1;
  } finally {
    env.CHARACTER_PROFILE_LINKING = originalFlag;
    if (dataSource.isInitialized) await dataSource.destroy();
  }
}

void main().then((code) => {
  process.exitCode = code;
});
