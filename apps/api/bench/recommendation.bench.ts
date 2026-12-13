// M-Rec-1 T07 推荐主流程 P95 基线压测（service 级，进程内计时）
// 依据：docs/04-功能交付档案/M-Rec-1-智能推荐/02-技术方案.md §九 性能（80 候选 P95 <300ms）
//       §三 池拆分（RECOMMEND_POOL_SOFT_CAP=80，work 70% / global 30%）
//
// 口径说明：
// - 测量层为 RecommendationService.recommend（进程内完整编排：一跳召回 → work+global 池 → 打分 → 截断），
//   不含 HTTP 栈开销；一跳召回用空 scene 角色走 fast path（不产生 graph 候选，纯池打分）。
// - 数据量对齐 §九：80 候选（work 56 + global 24，70/30 拆分），各带标签与正文。
// - 幂等：固定种子作者/作品，先清理既有数据再重建，可重复跑、结果可复现。
// - 事件信号表为空（近 24h 无正反馈），dismiss 不屏蔽；缓存按 req_id 唯一避免命中（每次新 req_id）。
//
// 运行（必须由 shell 显式注入 DATABASE_URL，ESM import 提升先于脚本内赋值）：
//   $env:DATABASE_URL='postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_perf'
//   pnpm --filter @storyforge/api exec tsx bench/recommendation.bench.ts
import { createHash, randomUUID } from 'node:crypto';
import { createDataSource } from '../src/database/data-source';
import { RecommendationService } from '../src/knowledge/recommendation/recommendation.service';
import { OneHopRecallService } from '../src/knowledge/recommendation/one-hop-recall.service';
import { ScoringService } from '../src/knowledge/recommendation/scoring.service';
import { RecommendationEventsService } from '../src/knowledge/recommendation/recommendation-events.service';
import { RECOMMEND_WORK_POOL_RATIO, RECOMMEND_POOL_SOFT_CAP } from '@storyforge/contracts';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_perf';
const AUTHOR_ID = '00000000-0000-4000-8000-000000000c52';
const WORK_ID = '00000000-0000-4000-8000-000000000c53';
const WORK_POOL = Math.floor(RECOMMEND_POOL_SOFT_CAP * RECOMMEND_WORK_POOL_RATIO); // 56
const GLOBAL_POOL = RECOMMEND_POOL_SOFT_CAP - WORK_POOL; // 24
const CANDIDATES = RECOMMEND_POOL_SOFT_CAP; // 80
const ITER = 100;
const WARMUP = 5;
const ABS_GATE_P95 = 300; // 技术方案 §九：80 候选 P95 <300ms

process.env.DATABASE_URL = DATABASE_URL;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank))]!;
}

function ms(start: number): number {
  return Number((performance.now() - start).toFixed(2));
}

function summarize(samples: number[]): { p50: number; p95: number; p99: number; n: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    n: sorted.length
  };
}

async function seed(ds: import('typeorm').DataSource): Promise<void> {
  console.log(`[bench] 预建作者（owner=${AUTHOR_ID}）与作品（work=${WORK_ID}）...`);
  await ds.query(
    `INSERT INTO authors (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [AUTHOR_ID, `rec-bench-${AUTHOR_ID}@example.com`, 'Rec Bench', 'x']
  );
  await ds.query(
    `INSERT INTO works (id, author_id, title, description) VALUES ($1, $2, $3, '')
     ON CONFLICT (id) DO NOTHING`,
    [WORK_ID, AUTHOR_ID, '推荐基准作品']
  );

  console.log(`[bench] 幂等清理 owner=${AUTHOR_ID} 的既有压测数据...`);
  await ds.query('DELETE FROM knowledge_entry_tags WHERE entry_id IN (SELECT id FROM knowledge_entries WHERE owner_id = $1)', [AUTHOR_ID]);
  await ds.query('DELETE FROM knowledge_entries WHERE owner_id = $1', [AUTHOR_ID]);

  console.log(`[bench] 插入 ${CANDIDATES} 条候选（work ${WORK_POOL} + global ${GLOBAL_POOL}）...`);
  const SQL = `INSERT INTO knowledge_entries
    (id, owner_id, library_scope, work_id, entry_type, title, title_key,
     original_text, content_hash, search_text, origin, version, created_at, updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`;
  const ids: string[] = [];
  for (let i = 0; i < CANDIDATES; i++) {
    const isWork = i < WORK_POOL;
    const id = randomUUID();
    const text = `推荐基准条目 ${i} 正文：${'用于推荐打分压测的片段。'.repeat((i % 8) + 1)}`;
    const now = new Date();
    await ds.query(SQL, [
      id,
      AUTHOR_ID,
      isWork ? 'work' : 'global',
      isWork ? WORK_ID : null,
      i % 3 === 0 ? 'character' : i % 3 === 1 ? 'setting' : 'article',
      `候选条目 ${i}`,
      `候选条目 ${i}`,
      text,
      createHash('sha256').update(text).digest('hex'),
      `候选条目 ${i} 主题 ${i % 20}`,
      'manual',
      1,
      now,
      now
    ]);
    ids.push(id);
  }
}

async function main(): Promise<void> {
  const ds = createDataSource(DATABASE_URL);
  await ds.initialize();
  console.log(`[bench] db=${DATABASE_URL}`);

  // 对齐库结构（幂等）：确保 recommendation_events 等表存在，信号读取走干净主路径
  const executed = await ds.runMigrations();
  if (executed.length > 0) {
    console.log(`[bench] 迁移补齐：${executed.map((m) => m.name).join(', ')}`);
  }

  await seed(ds);
  console.log(`[bench] 数据就绪：${CANDIDATES} 候选（work ${WORK_POOL} / global ${GLOBAL_POOL}）`);

  const svc = new RecommendationService(
    ds,
    new OneHopRecallService(ds),
    new ScoringService(),
    new RecommendationEventsService(ds)
  );

  const call = async (i: number): Promise<void> => {
    await svc.recommend(AUTHOR_ID, WORK_ID, {
      chapter_id: '00000000-0000-4000-8000-000000000c54',
      text_window: `当前章节文本 ${i}：主角走进森林，遇见精灵。`,
      scene_character_ids: [],
      scene_character_names: [],
      // 每轮唯一标签：使 buildCacheKey 逐轮变化，强制绕过推荐缓存，
      // 命中真实「一跳召回 → work+global 池 → 六项打分 → 截断」编排路径
      // （若复用固定标签，第 2 轮起命中缓存，P95 会失真为亚毫秒级）
      work_tags: [`主题 ${i}`, '奇幻'],
      chapter_tags: [`主题 ${i}`],
      recent_ref_ids: [],
      exclude_ids: [],
      surface: 'editor',
      limit: 8,
      req_id: `bench-${i}-${randomUUID()}`
    });
  };

  for (let i = 0; i < WARMUP; i++) {
    await call(i);
  }

  console.log(`[bench] ① recommend × ${ITER}（80 候选，并发=1 顺序）...`);
  const samples: number[] = [];
  for (let i = 0; i < ITER; i++) {
    const t0 = performance.now();
    await call(i);
    samples.push(ms(t0));
  }

  const summary = summarize(samples);
  console.log('\n══════════ M-Rec-1 T07 推荐主流程压测 ══════════');
  console.log(`数据=${CANDIDATES} 候选（work ${WORK_POOL} / global ${GLOBAL_POOL}）  并发=1（顺序）`);
  console.log(`recommend  N=${summary.n}   P50=${summary.p50}ms  P95=${summary.p95}ms  P99=${summary.p99}ms`);
  const pass = summary.p95 <= ABS_GATE_P95;
  console.log(`单侧绝对门禁（P95 ≤ ${ABS_GATE_P95}ms）：${pass ? '✅ PASS' : '❌ FAIL'}`);
  console.log(`BENCH_JSON ${JSON.stringify({ candidates: CANDIDATES, work_pool: WORK_POOL, global_pool: GLOBAL_POOL, recommend: summary })}`);
  console.log('═════════════════════════════════════════════');

  await ds.destroy();
  if (!pass) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[bench] 失败：', err);
  process.exitCode = 1;
});
