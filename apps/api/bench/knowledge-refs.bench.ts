// M3c-5 T15 / D19 引用计数 P95 基线对比压测（service 级，进程内计时）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/03-任务规划.md §八、02-技术方案.md §5.5
//
// 口径说明：
// - 列表 / 详情 / 删除预检三个端点没有运行时开关（引用计数聚合在 entries.service 中无条件执行），
//   因此「开关关 vs 开关开」不可行，改用「代码基线 764a956（T11 引用计数落地前）vs 当前 HEAD」同库同数据集对比。
// - 测量层为 service 方法（进程内直接调用），不含 HTTP 栈开销；列表/详情在两侧均存在，预检端点由 T12 引入，
//   基线侧不存在 → 基线运行自动 SKIP，仅 HEAD 侧给出实测值（报告按新增端点处理）。
// - 数据量级对齐 D19：1 万全局条目 + 10 万作品引用（前 1000 条各被 100 个作品引用）。
// - 幂等：以固定种子作者 owner_id 清理既有数据后重建，可重复跑、结果可复现。
//
// 运行（必须由 shell 显式注入 DATABASE_URL，ESM import 提升先于脚本内赋值）：
//   $env:DATABASE_URL='postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_perf'
//   pnpm --filter @storyforge/api exec tsx bench/knowledge-refs.bench.ts
import { execSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createDataSource } from '../src/database/data-source';
import { KnowledgeEntryEntity } from '../src/database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../src/database/knowledge-work-ref.entity';
import { WorkEntity } from '../src/database/work.entity';
import { KnowledgeEntriesService } from '../src/knowledge/entries.service';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_perf';
const AUTHOR_ID = '00000000-0000-4000-8000-000000000c41';
const ENTRY_N = 10_000; // D19：至少 1 万条目
const REF_ENTRY_N = 1_000; // 前 1000 条被引用，便于预检有真实聚合量
const REF_WORK_N = 100; // 每个被引用条目关联 100 个作品
const REFS_N = REF_ENTRY_N * REF_WORK_N; // 10 万关联
const LIST_ITER = 200;
const DETAIL_ITER = 200;
const PREVIEW_ITER = 100;
const WARMUP = 5;
const ABS_GATE_P95 = 1000; // 单侧绝对门禁（对齐 M3c-3 T41 列表 P95 门禁）

process.env.DATABASE_URL = DATABASE_URL;

// 最近秩百分位：idx = ceil(p/100 * n) - 1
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

function shortCommit(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

async function seed(ds: import('typeorm').DataSource): Promise<string[]> {
  const entryRepo = ds.getRepository(KnowledgeEntryEntity);
  const workRepo = ds.getRepository(WorkEntity);

  console.log(`[bench] 预建作者（owner=${AUTHOR_ID}）...`);
  await ds.query(
    `INSERT INTO authors (id, email, display_name, password_hash) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [AUTHOR_ID, `kb-refs-bench-${AUTHOR_ID}@example.com`, 'KB Refs Bench', 'x']
  );

  console.log(`[bench] 幂等清理 owner=${AUTHOR_ID} 的既有压测数据...`);
  await ds.query('DELETE FROM knowledge_work_refs WHERE owner_id = $1', [AUTHOR_ID]);
  await ds.query('DELETE FROM knowledge_entries WHERE owner_id = $1', [AUTHOR_ID]);
  await ds.query('DELETE FROM works WHERE author_id = $1', [AUTHOR_ID]);

  console.log(`[bench] 插入 ${REF_WORK_N} 个作品...`);
  const works: WorkEntity[] = [];
  for (let i = 0; i < REF_WORK_N; i++) {
    works.push(workRepo.create({ id: randomUUID(), author_id: AUTHOR_ID, title: `性能作品 ${i}`, description: '' }));
  }
  await workRepo.save(works);

  console.log(`[bench] 插入 ${ENTRY_N} 条全局条目...`);
  const entryIds: string[] = [];
  const CHUNK = 500;
  for (let start = 0; start < ENTRY_N; start += CHUNK) {
    const chunk: KnowledgeEntryEntity[] = [];
    for (let i = start; i < Math.min(start + CHUNK, ENTRY_N); i++) {
      const id = randomUUID();
      entryIds.push(id);
      const text = `性能条目 ${i} 原文：${'用于压测的正文片段。'.repeat((i % 20) + 1)}`;
      chunk.push(
        entryRepo.create({
          id,
          owner_id: AUTHOR_ID,
          library_scope: 'global',
          work_id: null,
          entry_type: 'article',
          title: `性能条目 ${i}`,
          title_key: `性能条目 ${i}`.toLowerCase(),
          original_text: text,
          content_hash: createHash('sha256').update(text).digest('hex'),
          // 关键词按 200 个桶分布，使列表每次命中 50 条（10000/200）
          search_text: `性能条目 ${i} 关键词 ${i % 200}`,
          origin: 'manual',
          version: 1
        })
      );
    }
    await entryRepo.save(chunk);
  }

  console.log(`[bench] 插入 ${REFS_N} 条作品引用（UNNEST 批量）...`);
  const refIds: string[] = [];
  const refWorkIds: string[] = [];
  const refEntryIds: string[] = [];
  for (let i = 0; i < REFS_N; i++) {
    refIds.push(randomUUID());
    // 前 1000 条条目 × 100 个作品，覆盖完全（每个 (entry, work) 对唯一）
    refEntryIds.push(entryIds[i % REF_ENTRY_N]!);
    refWorkIds.push(works[Math.floor(i / REF_ENTRY_N)]!.id);
  }
  await ds.query(
    `INSERT INTO knowledge_work_refs (id, owner_id, work_id, entry_id, snapshot_title, snapshot_type, added_by)
     SELECT t.id, $2::uuid, t.work_id, t.entry_id, '性能快照', 'article', $2::uuid
     FROM unnest($1::uuid[], $3::uuid[], $4::uuid[]) AS t(id, work_id, entry_id)`,
    [refIds, AUTHOR_ID, refWorkIds, refEntryIds]
  );

  return entryIds;
}

async function main(): Promise<void> {
  const ds = createDataSource(DATABASE_URL);
  await ds.initialize();

  const commit = shortCommit();
  console.log(`[bench] commit=${commit} db=${DATABASE_URL}`);

  const entryIds = await seed(ds);
  console.log(`[bench] 数据就绪：${ENTRY_N} 条目 / ${REFS_N} 引用`);

  const entriesSvc = new KnowledgeEntriesService(ds);
  const heavyId = entryIds[0]!; // 有 100 条引用，覆盖详情聚合与预检
  const lightId = entryIds[ENTRY_N - 1]!; // 无引用条目，详情计数为 0 的常规路径

  // 预检服务由 T12 引入，基线 worktree（764a956）不存在 → 动态导入并降级 SKIP
  let previewSvc: { previewReferences(authorId: string, entryId: string): Promise<unknown> } | null = null;
  try {
    const mod = await import('../src/knowledge/references.service');
    previewSvc = new mod.KnowledgeReferencesService(ds);
  } catch {
    console.log('[bench] 未找到 references.service（基线侧）→ 预检组 SKIP');
  }

  const list = async (i: number): Promise<void> => {
    await entriesSvc.listEntries(AUTHOR_ID, { scope: 'global', keyword: `关键词 ${i % 200}`, limit: 50 });
  };
  const detail = async (id: string): Promise<void> => {
    await entriesSvc.getEntry(AUTHOR_ID, id, { scope: 'global' });
  };
  const preview = async (): Promise<void> => {
    await previewSvc!.previewReferences(AUTHOR_ID, heavyId);
  };

  for (let i = 0; i < WARMUP; i++) {
    await list(i);
    await detail(heavyId);
    await detail(lightId);
    if (previewSvc) await preview();
  }

  console.log(`[bench] ① 列表 listEntries × ${LIST_ITER} ...`);
  const listSamples: number[] = [];
  for (let i = 0; i < LIST_ITER; i++) {
    const t0 = performance.now();
    await list(i);
    listSamples.push(ms(t0));
  }

  console.log(`[bench] ② 详情 getEntry × ${DETAIL_ITER}（${DETAIL_ITER / 2} 有引用 + ${DETAIL_ITER / 2} 无引用）...`);
  const detailHeavySamples: number[] = [];
  const detailLightSamples: number[] = [];
  for (let i = 0; i < DETAIL_ITER; i++) {
    const t0 = performance.now();
    await detail(i % 2 === 0 ? heavyId : lightId);
    (i % 2 === 0 ? detailHeavySamples : detailLightSamples).push(ms(t0));
  }

  let previewSummary: { p50: number; p95: number; p99: number; n: number } | null = null;
  if (previewSvc) {
    console.log(`[bench] ③ 预检 previewReferences × ${PREVIEW_ITER} ...`);
    const previewSamples: number[] = [];
    for (let i = 0; i < PREVIEW_ITER; i++) {
      const t0 = performance.now();
      await preview();
      previewSamples.push(ms(t0));
    }
    previewSummary = summarize(previewSamples);
  }

  const listSummary = summarize(listSamples);
  const detailHeavySummary = summarize(detailHeavySamples);
  const detailLightSummary = summarize(detailLightSamples);

  console.log('\n══════════ M3c-5 T15 引用计数基线压测 ══════════');
  console.log(`commit=${commit}  数据=${ENTRY_N} 条目 / ${REFS_N} 引用  并发=1（顺序）`);
  console.log(`列表  N=${listSummary.n}   P50=${listSummary.p50}ms  P95=${listSummary.p95}ms  P99=${listSummary.p99}ms`);
  console.log(`详情重 N=${detailHeavySummary.n}（100 关联）  P50=${detailHeavySummary.p50}ms  P95=${detailHeavySummary.p95}ms  P99=${detailHeavySummary.p99}ms`);
  console.log(`详情轻 N=${detailLightSummary.n}（0 关联）   P50=${detailLightSummary.p50}ms  P95=${detailLightSummary.p95}ms  P99=${detailLightSummary.p99}ms`);
  console.log(
    previewSummary
      ? `预检  N=${previewSummary.n}   P50=${previewSummary.p50}ms  P95=${previewSummary.p95}ms  P99=${previewSummary.p99}ms`
      : '预检  SKIP（该提交无 references.service）'
  );
  const pass =
    listSummary.p95 <= ABS_GATE_P95 &&
    detailHeavySummary.p95 <= ABS_GATE_P95 &&
    detailLightSummary.p95 <= ABS_GATE_P95 &&
    (!previewSummary || previewSummary.p95 <= ABS_GATE_P95);
  console.log(`单侧绝对门禁（P95 ≤ ${ABS_GATE_P95}ms）：${pass ? '✅ PASS' : '❌ FAIL'}`);
  console.log(
    `BENCH_JSON ${JSON.stringify({
      commit,
      entries: ENTRY_N,
      refs: REFS_N,
      list: listSummary,
      detail_heavy: detailHeavySummary,
      detail_light: detailLightSummary,
      preflight: previewSummary
    })}`
  );
  console.log('═════════════════════════════════════════════');

  await ds.destroy();
  if (!pass) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[bench] 失败：', err);
  process.exitCode = 1;
});
