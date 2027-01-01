import { describe, expect, it } from 'vitest';
import type { HttpMetricsSnapshot } from './http-metrics';
import { renderPrometheusText } from './prometheus-format';
import type { OpsMetrics } from './ops.service';

// R-1 · Prometheus 文本格式渲染：序列名、标签、单位换算、null 省略、来源错误标记

const CHAPTERS = 'route="/api/v1/works/:workId/chapters"';

const http: HttpMetricsSnapshot = {
  requests: [
    { method: 'GET', route: '/api/v1/works/:workId/chapters', status: 200, count: 2 },
    { method: 'GET', route: '/api/v1/health/ready', status: 200, count: 7 }
  ],
  durations: [{ method: 'GET', route: '/api/v1/works/:workId/chapters', buckets: [0, 0, 0, 0, 1, 2, 2, 2, 2, 2, 2], sum: 0.9, count: 2 }]
};

const metrics: OpsMetrics = {
  generated_at: '2026-12-31T00:00:00.000Z',
  queue: {
    'ai-task': { waiting: 3, active: 0, delayed: 0, failed: 0, completed: 10 },
    'knowledge-jobs': { waiting: 0, active: 0, delayed: 0, failed: 0, completed: 0 }
  },
  tasks: { window_hours: 24, finished: 4, failed: 1, failure_rate: 0.25, generation_p95_ms: 2000, generation_samples: 3 },
  sse: { open: 2, opened: 5, closed: 3 },
  collab: {
    window_started_at: '2026-12-30T00:00:00.000Z',
    conflict_409: 2,
    saves_since_start: 3,
    conflict_rate: 0.6667,
    saves_24h: 4,
    audit_daily: [
      { day: '2026-12-30', count: 1 },
      { day: '2026-12-31', count: 2 }
    ],
    notifications_unread: 5,
    runtime_flag_warnings: 1,
    errors: []
  }
};

/** 逐行断言包含 / 不包含；失败信息带出具体是哪一行 */
function expectLines(text: string, present: readonly string[], absent: readonly string[] = []): void {
  for (const line of present) expect(text, `应包含 ${line}`).toContain(line);
  for (const line of absent) expect(text, `不应包含 ${line}`).not.toContain(line);
}

describe('renderPrometheusText', () => {
  it('正常数据：up / 队列 / 任务（毫秒换算秒）/ SSE 序列与标签，无来源错误', () => {
    expectLines(renderPrometheusText({ metrics, http }), [
      '# HELP storyforge_up ',
      'storyforge_up 1\n',
      '# TYPE storyforge_queue_jobs gauge\n',
      'storyforge_queue_jobs{queue="ai-task",state="waiting"} 3\n',
      'storyforge_queue_jobs{queue="knowledge-jobs",state="completed"} 0\n',
      '# TYPE storyforge_ai_task_failure_rate gauge\n',
      'storyforge_ai_tasks_finished{window="24h"} 4\n',
      'storyforge_ai_tasks_failed{window="24h"} 1\n',
      'storyforge_ai_task_failure_rate{window="24h"} 0.25\n',
      'storyforge_ai_task_generation_p95_seconds{window="24h"} 2\n',
      'storyforge_ai_task_generation_samples{window="24h"} 3\n',
      '# TYPE storyforge_sse_connections_opened_total counter\n',
      'storyforge_sse_connections_open 2\n',
      'storyforge_sse_connections_opened_total 5\n',
      'storyforge_sse_connections_closed_total 3\n',
      '# TYPE storyforge_collab_save_conflicts_total counter\n',
      'storyforge_collab_save_conflicts_total 2\n',
      '# TYPE storyforge_collab_saves gauge\n',
      'storyforge_collab_saves{window="process"} 3\n',
      'storyforge_collab_saves{window="24h"} 4\n',
      '# TYPE storyforge_collab_save_conflict_rate gauge\n',
      'storyforge_collab_save_conflict_rate{window="process"} 0.6667\n',
      '# TYPE storyforge_collab_audit_events gauge\n',
      'storyforge_collab_audit_events{day="2026-12-30"} 1\n',
      'storyforge_collab_audit_events{day="2026-12-31"} 2\n',
      '# TYPE storyforge_collab_notifications_unread gauge\n',
      'storyforge_collab_notifications_unread 5\n',
      'storyforge_collab_runtime_flag_warnings 1\n'
    ], ['storyforge_metrics_source_error']);
    expect(renderPrometheusText({ metrics, http }).endsWith('\n')).toBe(true);
  });

  // 07 T5.1：同一指标族下 window="process" / window="24h" 两个样本只出一组 HELP / TYPE（重复 HELP 会让抓取失败）
  it('collab：两个 window 的 saves 共用一组 HELP / TYPE，不重复输出', () => {
    const text = renderPrometheusText({ metrics, http });
    expect(text.match(/# HELP storyforge_collab_saves /g)).toHaveLength(1);
    expect(text.match(/# TYPE storyforge_collab_saves /g)).toHaveLength(1);
  });

  it('collab 来源错误：失败来源的序列省略并标 metrics_source_error，其余 collab 序列照常；分母缺失时比率一并省略', () => {
    const text = renderPrometheusText({
      metrics: {
        ...metrics,
        collab: {
          ...metrics.collab,
          saves_since_start: null,
          conflict_rate: null,
          saves_24h: null,
          audit_daily: null,
          errors: ['collab:saves', 'collab:audit_daily']
        }
      },
      http
    });
    expectLines(text, [
      'storyforge_metrics_source_error{source="collab:saves"} 1\n',
      'storyforge_metrics_source_error{source="collab:audit_daily"} 1\n',
      'storyforge_collab_save_conflicts_total 2\n',
      'storyforge_collab_notifications_unread 5\n'
    ], ['storyforge_collab_saves', 'storyforge_collab_save_conflict_rate', 'storyforge_collab_audit_events']);
  });

  it('collab 比率：分母为 0 时 conflict_rate 省略，保存数 0 照常输出（0 是观测值，不是缺数据）', () => {
    const text = renderPrometheusText({
      metrics: {
        ...metrics,
        collab: { ...metrics.collab, conflict_409: 0, saves_since_start: 0, conflict_rate: null, saves_24h: 0 }
      },
      http: { requests: [], durations: [] }
    });
    expectLines(
      text,
      ['storyforge_collab_save_conflicts_total 0\n', 'storyforge_collab_saves{window="process"} 0\n', 'storyforge_collab_saves{window="24h"} 0\n'],
      ['storyforge_collab_save_conflict_rate']
    );
  });

  it('HTTP：计数器带状态码标签；直方图输出累计桶 / +Inf / _sum / _count；只计数路由不进直方图', () => {
    expectLines(renderPrometheusText({ metrics, http }), [
      '# TYPE storyforge_http_requests_total counter\n',
      `storyforge_http_requests_total{method="GET",${CHAPTERS},status="200"} 2\n`,
      'storyforge_http_requests_total{method="GET",route="/api/v1/health/ready",status="200"} 7\n',
      '# TYPE storyforge_http_request_duration_seconds histogram\n',
      `storyforge_http_request_duration_seconds_bucket{method="GET",${CHAPTERS},le="0.2"} 1\n`,
      `storyforge_http_request_duration_seconds_bucket{method="GET",${CHAPTERS},le="0.4"} 2\n`,
      `storyforge_http_request_duration_seconds_bucket{method="GET",${CHAPTERS},le="10"} 2\n`,
      `storyforge_http_request_duration_seconds_bucket{method="GET",${CHAPTERS},le="+Inf"} 2\n`,
      `storyforge_http_request_duration_seconds_sum{method="GET",${CHAPTERS}} 0.9\n`,
      `storyforge_http_request_duration_seconds_count{method="GET",${CHAPTERS}} 2\n`
    ], ['route="/api/v1/health/ready",le=']);
  });

  it('null 省略：无样本的失败率 / P95 不输出序列，空指标族连 HELP / TYPE 一起省略', () => {
    const text = renderPrometheusText({
      metrics: {
        ...metrics,
        tasks: { window_hours: 24, finished: 0, failed: 0, failure_rate: null, generation_p95_ms: null, generation_samples: 0 }
      },
      http: { requests: [], durations: [] }
    });
    expectLines(text, ['storyforge_ai_tasks_finished{window="24h"} 0\n'], [
      'storyforge_ai_task_failure_rate',
      'storyforge_ai_task_generation_p95_seconds',
      'storyforge_http_requests_total',
      'storyforge_http_request_duration_seconds'
    ]);
  });

  it('来源错误：输出 metrics_source_error 并省略该来源序列，不渲染成 0，也不带出错误原文', () => {
    const text = renderPrometheusText({
      metrics: {
        ...metrics,
        queue: { 'ai-task': { waiting: 1 }, 'knowledge-jobs': { error: 'ECONNREFUSED secret-host' } },
        tasks: { ...metrics.tasks, error: 'relation "ai_tasks" does not exist' }
      },
      http
    });
    expectLines(text, [
      'storyforge_metrics_source_error{source="queue:knowledge-jobs"} 1\n',
      'storyforge_metrics_source_error{source="tasks"} 1\n',
      'storyforge_queue_jobs{queue="ai-task",state="waiting"} 1\n'
    ], ['queue="knowledge-jobs"', 'storyforge_ai_task', 'ECONNREFUSED', 'does not exist']);
  });

  it('标签值转义：反斜杠、双引号、换行', () => {
    const text = renderPrometheusText({
      metrics,
      http: { requests: [{ method: 'GET', route: '/a"b\\c\nd', status: 200, count: 1 }], durations: [] }
    });
    expect(text).toContain('storyforge_http_requests_total{method="GET",route="/a\\"b\\\\c\\nd",status="200"} 1\n');
  });

  it('同样的输入渲染结果稳定', () => {
    const once = renderPrometheusText({ metrics, http });
    expect(renderPrometheusText({ metrics, http })).toBe(once);
  });
});
