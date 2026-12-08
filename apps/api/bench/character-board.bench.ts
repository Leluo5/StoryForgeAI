// RA-0 T07 · 角色版图 board 性能基准：200 角色（50 linked）服务级进程内计时
//
// 运行命令（PowerShell，cwd=StoryForgeAI）：
//   pnpm --filter @storyforge/api exec tsx bench/character-board.bench.ts
// 测试库环境变量（仅注释说明，代码不写死地址）：
//   DATABASE_URL=postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_test
//   REDIS_URL=redis://127.0.0.1:6380
//   NODE_ENV=test
//
// 前置：迁移已 up（TypeORM 模式，见 bench/knowledge.bench.ts）；本脚本每次运行会清理并
// 重建固定 AUTHOR/WORK 下的视图、角色与 50 条 ready 全局档案条目，因此可重复运行。
// 计时方式：进程内直接调用 CharacterViewService.getBoard（不经 HTTP），预热 3 轮、计时 30 轮，
// 输出 P50 / P95 / max；门禁两组（开关关闭 / 开启）P95 ≤ 1000ms，达标 exit 0，否则 exit 1。
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { DataSource } from 'typeorm';
import { env } from '../src/config/env';
import { CharacterViewService } from '../src/character/character-view.service';
import { CharacterEntity } from '../src/database/character.entity';
import { createDataSource } from '../src/database/data-source';
import { KnowledgeEntryEntity } from '../src/database/knowledge-entry.entity';
import { AuditService } from '../src/revision/audit.service';

const AUTHOR_ID = '1f2a3b4c-5d6e-4f5a-8b6c-7d8e9f0a1b2c';
const WORK_ID = '2a3b4c5d-6e7f-4a5b-9c6d-8e9f0a1b2c3d';
const TOTAL = 200;
const LINKED_COUNT = 50;
const WARMUP_ROUNDS = 3;
const TIMED_ROUNDS = 30;
const GATE_MS = 1000;
const CHUNK = 25;

const percentile = (sorted: number[], p: number) => {
  const index = Math.ceil(sorted.length * p) - 1;
  return sorted[Math.max(0, Math.min(index, sorted.length - 1))]!;
};

const elapsed = (start: number) => performance.now() - start;

async function seed(dataSource: DataSource): Promise<void> {
  // 清理上一轮残留（先删依赖，再删父行）
  await dataSource.query(
    `DELETE FROM character_view_nodes WHERE view_id IN (
       SELECT id FROM character_views WHERE work_id = $1
     )`,
    [WORK_ID]
  );
  await dataSource.query('DELETE FROM character_views WHERE work_id = $1', [WORK_ID]);
  await dataSource.query('DELETE FROM characters WHERE work_id = $1', [WORK_ID]);
  await dataSource.query('DELETE FROM knowledge_work_refs WHERE work_id = $1', [WORK_ID]);
  await dataSource.query(
    `DELETE FROM knowledge_entries WHERE owner_id = $1 AND entry_type = 'character'`,
    [AUTHOR_ID]
  );

  // 作者 / 作品（固定 id，可重复运行）
  await dataSource.query(
    `INSERT INTO authors (id, email, display_name, password_hash, created_at)
     VALUES ($1, $2, $3, $4, now()) ON CONFLICT (id) DO NOTHING`,
    [AUTHOR_ID, `board-bench-${AUTHOR_ID.slice(0, 8)}@example.com`, 'Board Bench Author', 'x']
  );
  await dataSource.query(
    `INSERT INTO works (id, author_id, title, description, created_at, updated_at)
     VALUES ($1, $2, $3, $4, now(), now()) ON CONFLICT (id) DO NOTHING`,
    [WORK_ID, AUTHOR_ID, '角色版图性能基准作品', 'RA-0 T07 角色版图 board 性能压测']
  );

  // 50 条全局角色档案（ready + identity）：linked 角色合并读取的全局基础层
  const entryRepo = dataSource.getRepository(KnowledgeEntryEntity);
  const entries: KnowledgeEntryEntity[] = [];
  for (let i = 1; i <= LINKED_COUNT; i++) {
    entries.push(
      entryRepo.create({
        // 目标表 id 均无 DB 默认值（M3b/M3c 迁移为裸 uuid 主键），直插必须显式生成
        id: randomUUID(),
        owner_id: AUTHOR_ID,
        library_scope: 'global',
        work_id: null,
        entry_type: 'character',
        type_source: 'manual',
        title: `压测全局档案-${String(i).padStart(3, '0')}`,
        title_key: `board-bench-${String(i).padStart(3, '0')}-${randomUUID().slice(0, 8)}`,
        original_text: `压测全局档案原始素材 #${i}`,
        content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
        search_text: `压测全局档案-${String(i).padStart(3, '0')}`,
        structured: {
          identity: `全局身份（知识库 · 档案 #${i}）`,
          personality: ['冷静', '守序'],
          background: `全局背景设定（压测 #${i}）`,
          speech_style: '慢条斯理'
        },
        structure_status: 'ready',
        origin: 'manual',
        version: 1
      })
    );
  }
  const savedEntries = await entryRepo.save(entries);

  // 200 角色：前 50 linked（开关开启时才走合并读取），其余 detached
  const characterRepo = dataSource.getRepository(CharacterEntity);
  const characters: CharacterEntity[] = [];
  for (let i = 1; i <= TOTAL; i++) {
    const linked = i <= LINKED_COUNT;
    const name = `压测角色-${String(i).padStart(3, '0')}`;
    characters.push(
      characterRepo.create({
        id: randomUUID(),
        work_id: WORK_ID,
        name,
        name_key: name,
        identity: `压测身份-${i}`,
        personality: `沉稳、守序（压测 #${i}）`,
        experience: `作品列经历（压测 #${i}）`,
        profile_mode: linked ? 'linked' : 'detached',
        source_character_id: linked ? savedEntries[i - 1]!.id : null,
        profile_overrides: {},
        profile_linked_at: linked ? new Date() : null
      })
    );
  }
  for (let i = 0; i < characters.length; i += CHUNK) {
    await characterRepo.save(characters.slice(i, i + CHUNK));
  }
}

const originalFlag = env.CHARACTER_PROFILE_LINKING;

interface GroupResult {
  label: string;
  flag: boolean;
  p50: number;
  p95: number;
  max: number;
}

async function measureGroup(
  viewService: CharacterViewService,
  viewId: string,
  label: string,
  flag: boolean
): Promise<GroupResult> {
  env.CHARACTER_PROFILE_LINKING = flag;
  try {
    for (let i = 0; i < WARMUP_ROUNDS; i++) {
      await viewService.getBoard(AUTHOR_ID, WORK_ID, viewId);
    }
    const samples: number[] = [];
    for (let i = 0; i < TIMED_ROUNDS; i++) {
      const start = performance.now();
      await viewService.getBoard(AUTHOR_ID, WORK_ID, viewId);
      samples.push(elapsed(start));
    }
    const sorted = [...samples].sort((a, b) => a - b);
    return {
      label,
      flag,
      p50: percentile(sorted, 0.5),
      p95: percentile(sorted, 0.95),
      max: sorted[sorted.length - 1]!
    };
  } finally {
    env.CHARACTER_PROFILE_LINKING = originalFlag;
  }
}

const run = async () => {
  const dataSource = createDataSource(process.env.DATABASE_URL ?? env.DATABASE_URL);
  await dataSource.initialize();
  try {
    await seed(dataSource);

    const audit = new AuditService(dataSource);
    const viewService = new CharacterViewService(dataSource, audit);
    // create 会先 ensureDefaultView，再把全部活跃角色加入新视图
    const view = await viewService.create(AUTHOR_ID, WORK_ID, { name: '200 角色压测视图' });

    const probe = await viewService.getBoard(AUTHOR_ID, WORK_ID, view.id);
    if (probe.members.length !== TOTAL) {
      console.warn(
        `[警告] board 成员数 ${probe.members.length} 与预期 ${TOTAL} 不一致，压测结果仅供参考`
      );
    }

    const results: GroupResult[] = [];
    results.push(await measureGroup(viewService, view.id, '开关关闭', false));
    results.push(await measureGroup(viewService, view.id, '开关开启', true));

    console.log(
      `\n══════════ RA-0 T07 角色版图 board 基准（${TOTAL} 角色 / ${LINKED_COUNT} linked）══════════`
    );
    for (const result of results) {
      const gate = result.p95 <= GATE_MS ? 'PASS' : 'FAIL';
      console.log(
        `${result.label}  P50=${result.p50.toFixed(1)}ms  P95=${result.p95.toFixed(1)}ms  ` +
          `max=${result.max.toFixed(1)}ms  [${gate}]（${TIMED_ROUNDS} 轮，门禁 P95 <= ${GATE_MS}ms）`
      );
    }
    const pass = results.every((result) => result.p95 <= GATE_MS);
    console.log(`结果：${pass ? 'PASS' : 'FAIL'}（两组均需 P95 <= ${GATE_MS}ms）`);
    process.exitCode = pass ? 0 : 1;
  } finally {
    env.CHARACTER_PROFILE_LINKING = originalFlag;
    await dataSource.destroy();
  }
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
