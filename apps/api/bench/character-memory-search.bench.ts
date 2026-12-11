// RA-2 T07 · 角色记忆检索性能基准：单角色 1,000 条记忆，进程内计时
//
// 运行命令（PowerShell，cwd=StoryForgeAI/apps/api）：
//   pnpm --filter @storyforge/api exec tsx bench/character-memory-search.bench.ts
// 测试库环境变量（仅注释说明，代码不写死地址）：
//   DATABASE_URL=postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_test
//   NODE_ENV=test
//
// 依据：docs/02-技术与架构/角色记忆载体技术方案.md §8 测试矩阵「性能：单角色 1,000 条
// 记忆检索 P95 < 100ms」；任务规划 T07 门禁 G4。
// 幂等：脚本以固定 AUTHOR/WORK/CHARACTER 清理既有记忆事件再插入 1,000 条，可重复运行。
// 计时方式：进程内直接调用 CharacterMemoryQueryService.search（不经 HTTP），预热 3 轮、
// 计时 30 轮，输出 P50 / P95 / max；门禁 P95 ≤ 100ms，达标 exit 0，否则 exit 1。
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { DataSource } from 'typeorm';
import { env } from '../src/config/env';
import { CharacterEntity } from '../src/database/character.entity';
import { CharacterMemoryEventEntity } from '../src/database/character-memory-event.entity';
import { createDataSource } from '../src/database/data-source';
import { CharacterMemoryQueryService } from '../src/character/character-memory-query.service';

const AUTHOR_ID = '3a4b5c6d-7e8f-4a5b-8c9d-0e1f2a3b4c5d';
const WORK_ID = '4b5c6d7e-8f9a-4b5c-9d0e-1f2a3b4c5d6e';
const CHARACTER_ID = '5c6d7e8f-9a0b-4c5d-9e0f-2a3b4c5d6e7f';
const TOTAL = 1000;
const WARMUP_ROUNDS = 3;
const TIMED_ROUNDS = 30;
const GATE_MS = 100;
const CHUNK = 100;

const percentile = (sorted: number[], p: number) => {
  const index = Math.ceil(sorted.length * p) - 1;
  return sorted[Math.max(0, Math.min(index, sorted.length - 1))]!;
};

const elapsed = (start: number) => performance.now() - start;

async function seed(dataSource: DataSource): Promise<void> {
  // 清理上一轮残留：固定 author/work/character 下的记忆事件、角色、作品、作者
  await dataSource.query('DELETE FROM character_memory_events WHERE work_id = $1', [WORK_ID]);
  await dataSource.query('DELETE FROM characters WHERE work_id = $1', [WORK_ID]);
  await dataSource.query('DELETE FROM works WHERE id = $1', [WORK_ID]);
  await dataSource.query('DELETE FROM authors WHERE id = $1', [AUTHOR_ID]);

  // 作者 / 作品 / 角色（固定 id，可重复运行）
  await dataSource.query(
    `INSERT INTO authors (id, email, display_name, password_hash, created_at)
     VALUES ($1, $2, $3, $4, now()) ON CONFLICT (id) DO NOTHING`,
    [AUTHOR_ID, `mem-bench-${AUTHOR_ID.slice(0, 8)}@example.com`, 'Memory Bench Author', 'x']
  );
  await dataSource.query(
    `INSERT INTO works (id, author_id, title, description, created_at, updated_at)
     VALUES ($1, $2, $3, $4, now(), now()) ON CONFLICT (id) DO NOTHING`,
    [WORK_ID, AUTHOR_ID, '角色记忆性能基准作品', 'RA-2 T07 记忆检索性能压测']
  );

  const characterRepo = dataSource.getRepository(CharacterEntity);
  const character = characterRepo.create({
    id: CHARACTER_ID,
    work_id: WORK_ID,
    name: '压测角色',
    name_key: `mem-bench-${randomUUID().slice(0, 8)}`,
    personality: '',
    experience: '',
    age: 20,
    gender: '男',
    age_band: 'young',
    attributes: [],
    origin: 'manual',
    version: 1
  });
  await characterRepo.save(character);

  // 1,000 条记忆事件：均匀分布于 4 类，summary 含中文词（simple 分词整串命中）
  const repo = dataSource.getRepository(CharacterMemoryEventEntity);
  const events: CharacterMemoryEventEntity[] = [];
  const types = ['experience', 'told', 'decision', 'relationship'] as const;
  for (let i = 1; i <= TOTAL; i++) {
    events.push(
      repo.create({
        id: randomUUID(),
        work_id: WORK_ID,
        character_id: CHARACTER_ID,
        chapter_id: null,
        event_type: types[i % types.length]!,
        summary: `压测记忆事件 ${i}：第${i}次下山历练宗门` + '内容补足'.repeat(5),
        source: 'author_confirmed',
        source_ref: null,
        occurred_at: null,
        created_at: new Date(Date.UTC(2026, 2, 1, 0, 0, Math.floor(i / 60), i % 60)),
        created_by: AUTHOR_ID,
        deleted_at: null
      })
    );
  }
  for (let i = 0; i < events.length; i += CHUNK) {
    await repo.save(events.slice(i, i + CHUNK));
  }
  console.log(`[bench] 种子完成：${TOTAL} 条记忆事件`);
}

async function run(): Promise<void> {
  const dataSource = createDataSource(process.env.DATABASE_URL ?? env.DATABASE_URL);
  await dataSource.initialize();
  try {
    await seed(dataSource);

    const queryService = new CharacterMemoryQueryService(dataSource);

    // 冒烟校验：种子命中数与命名空间正确
    const probe = await queryService.search(AUTHOR_ID, WORK_ID, CHARACTER_ID, { limit: 50 });
    if (probe.length !== 50) {
      console.warn(`[警告] 冒烟检索返回 ${probe.length} 条（预期 50），压测结果仅供参考`);
    }

    // 预热 3 轮（JIT / 连接池 / 索引缓存）
    for (let i = 0; i < WARMUP_ROUNDS; i++) {
      await queryService.search(AUTHOR_ID, WORK_ID, CHARACTER_ID, { limit: 50 });
    }

    // 计时 30 轮：检索最近 50 条（技术方案 §4.1 最近 N 默认 20 上限 50 的典型路径）
    const samples: number[] = [];
    for (let i = 0; i < TIMED_ROUNDS; i++) {
      const start = performance.now();
      await queryService.search(AUTHOR_ID, WORK_ID, CHARACTER_ID, { limit: 50 });
      samples.push(elapsed(start));
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const p50 = percentile(sorted, 0.5);
    const p95 = percentile(sorted, 0.95);
    const max = sorted[sorted.length - 1]!;
    const pass = p95 <= GATE_MS;

    console.log(`\n══════════ RA-2 T07 角色记忆检索基准（${TOTAL} 条 / limit 50）══════════`);
    console.log(
      `P50=${p50.toFixed(1)}ms  P95=${p95.toFixed(1)}ms  max=${max.toFixed(1)}ms  ` +
        `[${pass ? 'PASS' : 'FAIL'}]（${TIMED_ROUNDS} 轮，门禁 P95 <= ${GATE_MS}ms）`
    );
    console.log(`结果：${pass ? 'PASS' : 'FAIL'}`);
    process.exitCode = pass ? 0 : 1;
  } finally {
    await dataSource.destroy();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
