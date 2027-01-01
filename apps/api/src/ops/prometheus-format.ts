import type { OpsMetrics } from './ops.service';
import { HTTP_DURATION_BUCKETS_S, type HttpMetricsSnapshot } from './http-metrics';

// R-1 · Prometheus 文本格式 0.0.4 渲染（纯函数，无 I/O）。
//   - 基本单位秒；计数器以 _total 结尾；窗口用 {window="24h"} 标签
//   - 无样本的指标族整体省略（HELP / TYPE 也不输出），与 Prometheus 自身暴露格式一致
//   - 降级语义：某来源读取失败时输出 storyforge_metrics_source_error{source} 1 并省略该来源序列，
//     不把错误渲染成 0（0 与「没数据」在告警里含义不同）
const PREFIX = 'storyforge';

type MetricType = 'gauge' | 'counter' | 'histogram';
type LabelPair = readonly [name: string, value: string | number];

class TextBuilder {
  private readonly chunks: string[] = [];

  family(name: string, type: MetricType, help: string, samples: readonly string[]): void {
    if (samples.length === 0) return;
    this.chunks.push(`# HELP ${name} ${help}\n# TYPE ${name} ${type}\n`, ...samples);
  }

  build(): string {
    return this.chunks.join('');
  }
}

function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function formatNumber(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Number.POSITIVE_INFINITY) return '+Inf';
  if (value === Number.NEGATIVE_INFINITY) return '-Inf';
  return String(value);
}

function labels(pairs: readonly LabelPair[]): string {
  if (pairs.length === 0) return '';
  return `{${pairs.map(([name, value]) => `${name}="${escapeLabelValue(String(value))}"`).join(',')}}`;
}

function sample(name: string, pairs: readonly LabelPair[], value: number): string {
  return `${name}${labels(pairs)} ${formatNumber(value)}\n`;
}

/** 可无样本的单序列指标族：值为 null 时整体省略 */
function optionalFamily(
  builder: TextBuilder,
  name: string,
  type: MetricType,
  help: string,
  pairs: readonly LabelPair[],
  value: number | null
): void {
  builder.family(name, type, help, value === null ? [] : [sample(name, pairs, value)]);
}

/** 单样本：值为 null 时返回空数组——用于同一指标族下多个标签值各自可省略的场景 */
function optionalSample(name: string, pairs: readonly LabelPair[], value: number | null): string[] {
  return value === null ? [] : [sample(name, pairs, value)];
}

function renderQueue(metrics: OpsMetrics, builder: TextBuilder, sourceErrors: string[]): void {
  const samples: string[] = [];
  for (const [queue, value] of Object.entries(metrics.queue)) {
    if ('error' in value) {
      sourceErrors.push(`queue:${queue}`);
      continue;
    }
    for (const [state, count] of Object.entries(value)) {
      samples.push(sample(`${PREFIX}_queue_jobs`, [['queue', queue], ['state', state]], count));
    }
  }
  builder.family(`${PREFIX}_queue_jobs`, 'gauge', 'BullMQ 队列任务数（按队列与状态）。', samples);
}

function renderTasks(metrics: OpsMetrics, builder: TextBuilder, sourceErrors: string[]): void {
  const tasks = metrics.tasks;
  if (tasks.error !== undefined) {
    sourceErrors.push('tasks');
    return;
  }
  const window: LabelPair = ['window', `${tasks.window_hours}h`];
  optionalFamily(builder, `${PREFIX}_ai_tasks_finished`, 'gauge', '窗口内结束的 AI 任务数（succeeded + failed）。', [window], tasks.finished);
  optionalFamily(builder, `${PREFIX}_ai_tasks_failed`, 'gauge', '窗口内失败的 AI 任务数。', [window], tasks.failed);
  optionalFamily(
    builder,
    `${PREFIX}_ai_task_failure_rate`,
    'gauge',
    '窗口内任务失败率；无样本时省略。',
    [window],
    tasks.failure_rate
  );
  optionalFamily(
    builder,
    `${PREFIX}_ai_task_generation_p95_seconds`,
    'gauge',
    '窗口内 running→succeeded 耗时 P95（秒）；无样本时省略。',
    [window],
    tasks.generation_p95_ms === null ? null : tasks.generation_p95_ms / 1000
  );
  optionalFamily(builder, `${PREFIX}_ai_task_generation_samples`, 'gauge', '生成 P95 的样本数。', [window], tasks.generation_samples);
}

function renderSse(metrics: OpsMetrics, builder: TextBuilder): void {
  optionalFamily(builder, `${PREFIX}_sse_connections_open`, 'gauge', '当前打开的 SSE 连接数（进程内）。', [], metrics.sse.open);
  optionalFamily(builder, `${PREFIX}_sse_connections_opened_total`, 'counter', '进程启动以来建立的 SSE 连接数。', [], metrics.sse.opened);
  optionalFamily(builder, `${PREFIX}_sse_connections_closed_total`, 'counter', '进程启动以来关闭的 SSE 连接数。', [], metrics.sse.closed);
}

// 07 T5.1 · 协作治理指标。collab.errors 已是 metrics_source_error 的 source 取值（collab:<指标>），
// 直接并入来源错误列表；对应的序列按各字段是否为 null 省略。
function renderCollab(metrics: OpsMetrics, builder: TextBuilder, sourceErrors: string[]): void {
  const collab = metrics.collab;
  sourceErrors.push(...collab.errors);
  const process: LabelPair = ['window', 'process'];
  builder.family(
    `${PREFIX}_collab_save_conflicts_total`,
    'counter',
    '进程启动以来保存接口返回 409 的次数；重启归零。近 24h 的比率由记录规则 storyforge:collab_conflict_rate_24h 计算。',
    [sample(`${PREFIX}_collab_save_conflicts_total`, [], collab.conflict_409)]
  );
  builder.family(
    `${PREFIX}_collab_saves`,
    'gauge',
    'chapter_changes 新增行数；window="process" 为进程启动至今（与冲突计数同窗），window="24h" 为近 24 小时。',
    [
      ...optionalSample(`${PREFIX}_collab_saves`, [['window', 'process']], collab.saves_since_start),
      ...optionalSample(`${PREFIX}_collab_saves`, [['window', '24h']], collab.saves_24h)
    ]
  );
  optionalFamily(
    builder,
    `${PREFIX}_collab_save_conflict_rate`,
    'gauge',
    '进程启动至今的保存冲突率（409 / chapter_changes 新增行数）；分母为 0 或读取失败时省略。',
    [process],
    collab.conflict_rate
  );
  builder.family(
    `${PREFIX}_collab_audit_events`,
    'gauge',
    'audit_logs 近 7 个 UTC 日（含当日）的新增行数，按日补零。',
    (collab.audit_daily ?? []).map((bucket) =>
      sample(`${PREFIX}_collab_audit_events`, [['day', bucket.day]], bucket.count)
    )
  );
  optionalFamily(
    builder,
    `${PREFIX}_collab_notifications_unread`,
    'gauge',
    'notifications 未读总数（read_at 为空）。',
    [],
    collab.notifications_unread
  );
  optionalFamily(
    builder,
    `${PREFIX}_collab_runtime_flag_warnings`,
    'gauge',
    '运行态开关系统视角告警数（与 GET /api/v1/runtime-flags/effective 同一构建函数，不带作者上下文）；含 env 派生的提示性告警，总开关关闭时也非零。',
    [],
    collab.runtime_flag_warnings
  );
}

function renderHttp(http: HttpMetricsSnapshot, builder: TextBuilder): void {
  const requests = http.requests.map((entry) =>
    sample(
      `${PREFIX}_http_requests_total`,
      [['method', entry.method], ['route', entry.route], ['status', entry.status]],
      entry.count
    )
  );
  builder.family(
    `${PREFIX}_http_requests_total`,
    'counter',
    'HTTP 请求数（按方法、路由模式、状态码；含探针与指标端点自身）。',
    requests
  );

  const histogram = `${PREFIX}_http_request_duration_seconds`;
  const durations: string[] = [];
  for (const entry of http.durations) {
    const base: LabelPair[] = [['method', entry.method], ['route', entry.route]];
    for (let index = 0; index < HTTP_DURATION_BUCKETS_S.length; index += 1) {
      durations.push(sample(`${histogram}_bucket`, [...base, ['le', String(HTTP_DURATION_BUCKETS_S[index])]], entry.buckets[index] ?? 0));
    }
    durations.push(sample(`${histogram}_bucket`, [...base, ['le', '+Inf']], entry.count));
    durations.push(sample(`${histogram}_sum`, base, entry.sum));
    durations.push(sample(`${histogram}_count`, base, entry.count));
  }
  builder.family(
    histogram,
    'histogram',
    'HTTP 请求耗时直方图（秒）；不含 SSE 响应、就绪探针与指标端点自身。桶边界含告警阈值 0.8 / 1.5 / 3。',
    durations
  );
}

export interface PrometheusRenderInput {
  metrics: OpsMetrics;
  http: HttpMetricsSnapshot;
}

export function renderPrometheusText(input: PrometheusRenderInput): string {
  const builder = new TextBuilder();
  const sourceErrors: string[] = [];

  builder.family(`${PREFIX}_up`, 'gauge', '指标端点可被抓取即为 1。', [sample(`${PREFIX}_up`, [], 1)]);
  renderQueue(input.metrics, builder, sourceErrors);
  renderTasks(input.metrics, builder, sourceErrors);
  renderSse(input.metrics, builder);
  renderCollab(input.metrics, builder, sourceErrors);
  renderHttp(input.http, builder);
  builder.family(
    `${PREFIX}_metrics_source_error`,
    'gauge',
    '某来源读取失败时为 1（该来源的序列已省略，不代表 0）。',
    sourceErrors.map((source) => sample(`${PREFIX}_metrics_source_error`, [['source', source]], 1))
  );

  return builder.build();
}
