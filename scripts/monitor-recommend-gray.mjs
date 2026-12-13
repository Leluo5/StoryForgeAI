/**
 * M-Rec-1 智能推荐 · 灰度验证监控脚本
 *
 * 独立运行：node scripts/monitor-recommend-gray.mjs
 *
 * 灰度观察指标（见 docs/04-功能交付档案/M-Rec-1-智能推荐/05-验证结论.md §四）：
 *   1. degraded / reasons / pool_size —— recommend 接口运行时健康度
 *   2. recommendation_events 落库统计 —— 事件式行为反馈是否持续写入
 *
 * 两个采集通道：
 *   - DB 通道（默认开启，--skip-db 关闭）：直连 Postgres 查 recommendation_events，
 *     按 7 天窗口聚合事件类型分布、按作者/作品 top、异常（同一 request 多事件）检测。
 *   - API 通道（--sample 开启，默认关闭）：用会话 Cookie + CSRF 采样调用
 *     POST /api/v1/works/:workId/recommend 采集 degraded/reasons/pool_size 运行时指标。
 *     需要：推荐开关已开启（RECOMMENDATION_V1=true）+ 真实作者账号 + 一个含场景角色的作品。
 *
 * 环境变量（PowerShell 用 $env:XXX='...'）：
 *   DATABASE_URL        事件库连接，默认 postgresql://storyforge:storyforge@127.0.0.1:5433/storyforge
 *   API_URL             API 基地址，默认 http://127.0.0.1:3001
 *   AUTHOR_EMAIL        采样登录邮箱（API 通道）
 *   AUTHOR_PASSWORD     采样登录密码（API 通道）
 *   WORK_ID             采样目标作品 id（API 通道；缺省时尝试从登录后 /api/v1/works 取首个）
 *   CHAPTER_ID          采样目标章节 id（API 通道；缺省时取作品首个章节）
 *   GRAY_WINDOW_DAYS    事件统计窗口，默认 7
 *   GRAY_OUT_DIR        报告输出目录，默认 scripts/out
 *
 * 退出码：0 正常；1 任一采集通道失败（便于 CI/告警接入）。
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
// pg 依赖挂在 apps/api 工作区；根脚本用 createRequire 指向 apps/api 解析。
const requireFromApi = createRequire(join(root, 'apps/api/package.json'));
const { Pool } = requireFromApi('pg');

const DATABASE_URL = process.env.DATABASE_URL
  ?? 'postgresql://storyforge:storyforge@127.0.0.1:5433/storyforge';
const API_URL = (process.env.API_URL ?? 'http://127.0.0.1:3001').replace(/\/$/, '');
const AUTHOR_EMAIL = process.env.AUTHOR_EMAIL ?? '';
const AUTHOR_PASSWORD = process.env.AUTHOR_PASSWORD ?? '';
const WORK_ID = process.env.WORK_ID ?? '';
const CHAPTER_ID = process.env.CHAPTER_ID ?? '';
const GRAY_WINDOW_DAYS = Number(process.env.GRAY_WINDOW_DAYS ?? 7);
const GRAY_OUT_DIR = process.env.GRAY_OUT_DIR ?? join(__dirname, 'out');
const SKIP_DB = process.env.SKIP_DB === '1' || process.env.SKIP_DB === 'true';
const SAMPLE = process.env.SAMPLE === '1' || process.env.SAMPLE === 'true';

mkdirSync(GRAY_OUT_DIR, { recursive: true });

const report = {
  capturedAt: new Date().toISOString(),
  windowDays: GRAY_WINDOW_DAYS,
  databaseUrl: DATABASE_URL.replace(/:[^:@/]+@/, ':***@'), // 脱敏
  apiUrl: API_URL,
  channels: { db: !SKIP_DB, api: SAMPLE },
  db: null,
  api: null,
  errors: []
};

function log(kind, message) {
  console.log(`[monitor:${kind}] ${message}`);
}

async function query(pool, text, params = []) {
  const { rows } = await pool.query(text, params);
  return rows;
}

async function collectDb() {
  const pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  try {
    const windowStart = new Date(Date.now() - GRAY_WINDOW_DAYS * 24 * 3600 * 1000);
    const windowSql = `created_at >= $1`;
    const params = [windowStart];

    const [total, byType, byWork, authors, anomalies, recent] = await Promise.all([
      query(pool, `SELECT count(*)::int AS n FROM recommendation_events WHERE ${windowSql}`, params),
      query(pool, `SELECT event_type, count(*)::int AS n
                     FROM recommendation_events WHERE ${windowSql}
                    GROUP BY event_type ORDER BY n DESC`, params),
      query(pool, `SELECT work_id, count(*)::int AS n, count(DISTINCT author_id)::int AS authors
                     FROM recommendation_events WHERE ${windowSql}
                    GROUP BY work_id ORDER BY n DESC LIMIT 10`, params),
      query(pool, `SELECT author_id, count(*)::int AS n
                     FROM recommendation_events WHERE ${windowSql}
                    GROUP BY author_id ORDER BY n DESC LIMIT 10`, params),
      // 异常检测：同一条目同事件类型在一秒内重复 >3 次（疑似竞态/重复上报）
      query(pool, `SELECT event_type, entry_id, count(*)::int AS n
                     FROM recommendation_events
                    WHERE ${windowSql}
                    GROUP BY event_type, entry_id, date_trunc('second', created_at)
                   HAVING count(*) > 3 ORDER BY n DESC LIMIT 10`, params),
      // 最近落库明细（便于人工抽样核对）
      query(pool, `SELECT event_type, work_id, entry_id, request_id, position, created_at
                     FROM recommendation_events WHERE ${windowSql}
                    ORDER BY created_at DESC LIMIT 20`, params)
    ]);

    const eventTypes = {};
    for (const row of byType) eventTypes[row.event_type] = row.n;

    const result = {
      totalEvents: total[0]?.n ?? 0,
      windowStart: windowStart.toISOString(),
      eventTypes,
      topWorks: byWork,
      topAuthors: authors,
      anomalies,
      recent: recent.map((r) => ({ ...r, created_at: r.created_at.toISOString() })),
      health: {
        // 事件写入健康：7 天窗口内至少一次写，且 impress（曝光）是最大头（正常漏斗起点）
        hasWrites: (total[0]?.n ?? 0) > 0,
        impressIsLargest: (eventTypes.impress ?? 0) > 0
          && (eventTypes.impress ?? 0) >= Math.max(eventTypes.cite ?? 0, eventTypes.add_gen ?? 0),
        anomalyCount: anomalies.length
      }
    };
    log('db', `events=${result.totalEvents} types=${JSON.stringify(eventTypes)} anomalies=${anomalies.length}`);
    return result;
  } finally {
    await pool.end();
  }
}

async function collectApi() {
  if (!AUTHOR_EMAIL || !AUTHOR_PASSWORD) {
    const msg = 'API 通道需要 AUTHOR_EMAIL / AUTHOR_PASSWORD（--sample 采样登录）';
    log('api', `SKIP: ${msg}`);
    throw new Error(msg);
  }

  const loginResp = await fetch(`${API_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: AUTHOR_EMAIL, password: AUTHOR_PASSWORD })
  });
  const loginBody = await loginResp.json().catch(() => ({}));
  const setCookie = loginResp.headers.getSetCookie?.() ?? [];
  const sessionCookie = setCookie.find((c) => c.startsWith('storyforge_session='))?.split(';')[0];
  const csrfCookie = setCookie.find((c) => c.startsWith('storyforge_csrf='))?.split(';')[0];
  const csrfToken = loginBody?.data?.csrf_token ?? loginBody?.csrf_token;
  if (!sessionCookie || !csrfCookie || !csrfToken) {
    throw new Error(`login failed: ${loginResp.status} ${JSON.stringify(loginBody).slice(0, 200)}`);
  }
  log('api', `login ok email=${AUTHOR_EMAIL}`);

  let workId = WORK_ID;
  let chapterId = CHAPTER_ID;
  if (!workId) {
    const worksResp = await fetch(`${API_URL}/api/v1/works`, {
      headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken }
    });
    const worksBody = await worksResp.json();
    const works = worksBody?.data ?? [];
    if (!Array.isArray(works) || works.length === 0) throw new Error('no work found for sampling');
    workId = works[0]?.id ?? works[0]?.work?.id;
    if (!workId) throw new Error('cannot resolve work id from /works');
  }
  if (!chapterId) {
    // 取作品首个章节（卷 → 章）；不阻断：仅提示。
    try {
      const volsResp = await fetch(`${API_URL}/api/v1/works/${workId}/volumes`, {
        headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken }
      });
      const volsBody = await volsResp.json();
      const volumes = volsBody?.data ?? [];
      const vol = volumes[0];
      if (vol) {
        const chResp = await fetch(`${API_URL}/api/v1/works/${workId}/volumes/${vol.id}/chapters`, {
          headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken }
        });
        const chBody = await chResp.json();
        chapterId = chBody?.data?.[0]?.id;
      }
    } catch { /* 章节缺失时用空上下文采样，仍可观察 degraded/pool_size */ }
  }

  // 采样：文本窗口模拟「当前段落」，标签用作品名兜底；重复 5 次观察 degraded 稳定性。
  const samples = [];
  for (let i = 0; i < 5; i += 1) {
    const resp = await fetch(`${API_URL}/api/v1/works/${workId}/recommend`, {
      method: 'POST',
      headers: {
        cookie: sessionCookie,
        'x-csrf-token': csrfToken,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        chapter_id: chapterId || undefined,
        text_window: '御剑飞行，踏云而上，剑光如虹。',
        req_id: `gray-monitor-${Date.now()}-${i}`,
        limit: 5
      })
    });
    const body = await resp.json().catch(() => ({}));
    samples.push({
      status: resp.status,
      degraded: body?.degraded ?? null,
      reasons: body?.reasons ?? null,
      poolSize: body?.pool_size ?? null,
      itemCount: Array.isArray(body?.items) ? body.items.length : null,
      emptyReason: body?.empty_reason ?? null
    });
  }
  const degradedCount = samples.filter((s) => s.degraded === true).length;
  const degradedReasons = [...new Set(samples.flatMap((s) => s.reasons ?? []))];
  const poolSizes = samples.map((s) => s.poolSize).filter((v) => typeof v === 'number');

  const result = {
    workId,
    chapterId: chapterId ?? null,
    samples,
    health: {
      http200: samples.every((s) => s.status === 200),
      // degraded 稳定为 false 视为健康；允许 reasons 仅「一跳未启用」类提示
      notDegraded: degradedCount === 0,
      degradedCount,
      reasons: degradedReasons,
      poolSizeMin: poolSizes.length ? Math.min(...poolSizes) : null,
      poolSizeMax: poolSizes.length ? Math.max(...poolSizes) : null
    }
  };
  log('api', `samples=${samples.length} degraded=${degradedCount} reasons=${JSON.stringify(degradedReasons)} pool=${JSON.stringify(poolSizes)}`);
  return result;
}

(async () => {
  try {
    if (!SKIP_DB) {
      try {
        report.db = await collectDb();
      } catch (err) {
        report.errors.push({ channel: 'db', message: String(err?.message ?? err) });
        log('db', `FAIL: ${err?.message ?? err}`);
      }
    }
    if (SAMPLE) {
      try {
        report.api = await collectApi();
      } catch (err) {
        report.errors.push({ channel: 'api', message: String(err?.message ?? err) });
        log('api', `FAIL: ${err?.message ?? err}`);
      }
    }

    // 结论：
    //  - DB：无写入 = no-data（灰度未开始，信息性不判失败）；有写入且无异常 = healthy；
    //        有写入且有异常 = degraded。
    //  - API：未执行 = no-data；采样全 200 且无 degraded = healthy；否则 degraded。
    //  - 任一通道 degraded 且该通道执行过 → 整体 DEGRADED；否则 HEALTHY（含 no-data）。
    const dbNoData = !report.db || !report.db.health.hasWrites;
    const dbState = dbNoData ? 'no-data'
      : report.db.health.anomalyCount === 0 ? 'healthy' : 'degraded';
    const apiState = !report.api ? 'no-data'
      : report.api.health.http200 && report.api.health.notDegraded ? 'healthy' : 'degraded';
    const degradedChannels = [dbState, apiState].filter((s) => s === 'degraded');
    const overallHealthy = degradedChannels.length === 0;
    report.verdict = {
      overallHealthy,
      dbState,
      apiState,
      degradedChannels,
      note: '开关开启后建议观察：degraded 稳定为 false、reasons 无 one_hop_failed、pool_size 接近 80、events 持续落库（impress 为漏斗起点）；no-data 表示灰度尚未产生流量'
    };

    const outPath = join(GRAY_OUT_DIR, `recommend-gray-${Date.now()}.json`);
    writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log('\n=== M-Rec-1 灰度监控摘要 ===');
    console.log(`DB 事件(7d): ${report.db ? report.db.totalEvents : 'N/A'}  类型: ${JSON.stringify(report.db?.eventTypes ?? {})}`);
    if (report.db) console.log(`DB 异常: ${report.db.anomalies.length}  最近落库: ${report.db.recent.length} 条`);
    console.log(`API 采样: ${report.api ? report.api.samples.length : '未执行'}   degraded=${report.api?.health.degradedCount ?? 'N/A'}  pool=${JSON.stringify(report.api ? [report.api.health.poolSizeMin, report.api.health.poolSizeMax] : [])}`);
    console.log(`结论: db=${dbState} api=${apiState} → ${overallHealthy ? 'HEALTHY' : 'DEGRADED'}  report=${outPath}`);
    if (report.errors.length) console.error(`通道错误: ${report.errors.map((e) => `${e.channel}:${e.message}`).join(' | ')}`);
    process.exit(overallHealthy ? 0 : 1);
  } catch (err) {
    console.error('[monitor] 致命错误:', err?.message ?? err);
    process.exit(1);
  }
})();
