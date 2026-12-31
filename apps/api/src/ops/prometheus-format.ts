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
  renderHttp(input.http, builder);
  builder.family(
    `${PREFIX}_metrics_source_error`,
    'gauge',
    '某来源读取失败时为 1（该来源的序列已省略，不代表 0）。',
    sourceErrors.map((source) => sample(`${PREFIX}_metrics_source_error`, [['source', source]], 1))
  );

  return builder.build();
}
