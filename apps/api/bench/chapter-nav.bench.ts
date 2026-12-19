// M3c-9 T09 性能基准：1,000 章导航聚合与正文检索 P95
// 依据：docs/01-产品与设计/章节导航强化设计.md §2.2（聚合 P95 < 300ms、禁止 N+1）、§4.3（正文检索 P95 < 500ms、单组上限 50 条）
// 门禁：1,000 章聚合 P95 < 300ms、正文检索 P95 < 500ms；每组检索 ≤ 50 条。
// 幂等：固定种子作者/作品先删后插（重复跑不重复插、结果可复现）。
// 运行：pnpm --filter @storyforge/api bench:nav（依赖 postgres 5433 + 迁移已 up，不接入 CI 门禁）
import { createDataSource } from '../src/database/data-source';
import { ChapterNavigationService } from '../src/writing/chapter-navigation.service';
import { ChapterStageService } from '../src/writing/chapter-stage.service';
import { ChapterSearchService } from '../src/writing/chapter-search.service';
import { AuditService } from '../src/revision/audit.service';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://storyforge:storyforge@127.0.0.1:5433/storyforge_test';
const AUTHOR_ID = '00000000-0000-4000-8000-000000000c91';
const WORK_ID = '00000000-0000-4000-8000-000000000c92';
const VOLUME_COUNT = 4;
const CHAPTER_TOTAL = 1000;
const CHAPTERS_PER_VOLUME = CHAPTER_TOTAL / VOLUME_COUNT;
const ROUNDS = 20;
const WARMUP = 3;
const NAV_GATE_P95 = 300;
const SEARCH_GATE_P95 = 500;
const SEARCH_LIMIT = 50;

process.env.DATABASE_URL = DATABASE_URL;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[index]!;
}

function summarize(samples: number[]): { n: number; p50: number; p95: number; p99: number } {
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    n: sorted.length,
    p50: Number(percentile(sorted, 50).toFixed(2)),
    p95: Number(percentile(sorted, 95).toFixed(2)),
    p99: Number(percentile(sorted, 99).toFixed(2))
  };
}

async function seed(source: ReturnType<typeof createDataSource>): Promise<void> {
  await source.query('DELETE FROM works WHERE id = $1', [WORK_ID]);
  await source.query('DELETE FROM authors WHERE id = $1', [AUTHOR_ID]);
  await source.query(
    `INSERT INTO authors (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)`,
    [AUTHOR_ID, 'nav-bench@example.com', 'Nav Bench', 'x']
  );
  await source.query(
    `INSERT INTO works (id, author_id, title, description) VALUES ($1, $2, '基准作品', '')`,
    [WORK_ID, AUTHOR_ID]
  );

  for (let volumeIndex = 0; volumeIndex < VOLUME_COUNT; volumeIndex += 1) {
    const volumeId = `00000000-0000-4000-8000-000000000d0${volumeIndex + 1}`;
    await source.query(
      `INSERT INTO volumes (id, work_id, title, position) VALUES ($1, $2, $3, $4)`,
      [volumeId, WORK_ID, `第 ${volumeIndex + 1} 卷`, volumeIndex]
    );
    const from = volumeIndex * CHAPTERS_PER_VOLUME + 1;
    const to = (volumeIndex + 1) * CHAPTERS_PER_VOLUME;
    // 单语句批量造章：每章 12 段 × 固定长句，段落 pid 随机，position 全局递增；
    // search_text 与会话保存口径一致（段落以换行连接），保证检索走列而非解析 JSONB
    await source.query(
      `INSERT INTO chapters (id, work_id, volume_id, title, position, document, version, content_hash, search_text)
       SELECT gen_random_uuid(), $1, $2, '第 ' || n || ' 章', n,
              jsonb_build_object('type', 'doc', 'content',
                (SELECT jsonb_agg(jsonb_build_object(
                   'type', 'paragraph',
                   'attrs', jsonb_build_object('pid', gen_random_uuid()::text),
                   'content', jsonb_build_array(jsonb_build_object(
                     'type', 'text',
                     'text', '第 ' || n || ' 章第 ' || p || ' 段，雨夜推门而入，灯影摇晃，' || repeat('长夜未央。', 4)))))
                 FROM generate_series(1, 12) AS p)),
              1, repeat('0', 64),
              (SELECT string_agg('第 ' || n || ' 章第 ' || p || ' 段，雨夜推门而入，灯影摇晃，' || repeat('长夜未央。', 4), E'\\n' ORDER BY p)
                 FROM generate_series(1, 12) AS p)
       FROM generate_series($3::int, $4::int) AS n`,
      [WORK_ID, volumeId, from, to]
    );
  }
  // 状态簇数据：一半章挂待办，四分之一章挂未处理修订，便于计数查询走真实数据量
  await source.query(
    `INSERT INTO todos (id, work_id, chapter_id, title, status)
     SELECT gen_random_uuid(), $1, id, '待办', 'open' FROM chapters WHERE work_id = $1 AND position % 2 = 0`,
    [WORK_ID]
  );
  await source.query(
    `INSERT INTO revision_sets (id, chapter_id, base_version, actor_type, operations, status)
     SELECT gen_random_uuid(), id, 1, 'ai', '[]'::jsonb, 'pending'
     FROM chapters WHERE work_id = $1 AND position % 4 = 0`,
    [WORK_ID]
  );
}

async function main(): Promise<void> {
  const source = createDataSource(DATABASE_URL);
  if (!source.isInitialized) await source.initialize();
  await seed(source);

  const navigation = new ChapterNavigationService(source, new ChapterStageService(source, new AuditService(source)));
  const search = new ChapterSearchService(source);
  const queries = ['长夜未央', '雨夜推门', '灯影摇晃'];

  const navSamples: number[] = [];
  for (let round = 0; round < WARMUP + ROUNDS; round += 1) {
    const started = performance.now();
    const response = await navigation.navigation(AUTHOR_ID, WORK_ID);
    const elapsed = performance.now() - started;
    if (round >= WARMUP) navSamples.push(elapsed);
    if (response.volumes.length !== VOLUME_COUNT) {
      throw new Error(`卷数不符：${response.volumes.length}`);
    }
  }

  const searchSamples: number[] = [];
  for (let round = 0; round < WARMUP + ROUNDS; round += 1) {
    const query = queries[round % queries.length]!;
    const started = performance.now();
    const response = await search.search(AUTHOR_ID, WORK_ID, query, SEARCH_LIMIT);
    const elapsed = performance.now() - started;
    if (round >= WARMUP) searchSamples.push(elapsed);
    if (response.body.length > SEARCH_LIMIT) throw new Error(`检索超限：${response.body.length}`);
  }

  const navSummary = summarize(navSamples);
  const searchSummary = summarize(searchSamples);
  console.log(`聚合  N=${navSummary.n}  P50=${navSummary.p50}ms  P95=${navSummary.p95}ms  P99=${navSummary.p99}ms`);
  console.log(`检索  N=${searchSummary.n}  P50=${searchSummary.p50}ms  P95=${searchSummary.p95}ms  P99=${searchSummary.p99}ms`);
  const pass = navSummary.p95 <= NAV_GATE_P95 && searchSummary.p95 <= SEARCH_GATE_P95;
  console.log(`门禁（聚合 P95 ≤ ${NAV_GATE_P95}ms、检索 P95 ≤ ${SEARCH_GATE_P95}ms）：${pass ? '✅ PASS' : '❌ FAIL'}`);
  console.log(`BENCH_JSON ${JSON.stringify({ chapters: CHAPTER_TOTAL, nav: navSummary, search: searchSummary })}`);

  await source.destroy();
  if (!pass) process.exitCode = 1;
}

main().catch((error) => {
  console.error('[bench] 失败：', error);
  process.exitCode = 1;
});
