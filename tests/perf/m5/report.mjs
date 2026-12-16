// M5 T01/T10：性能采样聚合。读取 test-results/perf/m5/*.json，生成 summary.md（发布报告原始证据）。
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { OUT_DIR, hardware, readResult } from './lib.mjs';
import { THRESHOLDS } from './thresholds.mjs';

const api = readResult('api-load');
const sse = readResult('sse-first-byte');
const queue = readResult('queue-limit');
const editor = readResult('editor-input');
const nav = readResult('chapter-nav');

const rows = [];
function row(item, metric, value, limit, pass, evidence) {
  rows.push({ item, metric, value, limit, pass, evidence });
}

if (api) {
  row('M5-03 接口性能', 'P95 / P99', `${api.overall.p95}ms / ${api.overall.p99}ms`, `≤${THRESHOLDS.api.p95Ms}ms / ≤${THRESHOLDS.api.p99Ms}ms`, api.overall.pass, 'api-load.json');
  row('M5-05 并发错误率', '50 并发错误率', `${(api.errorRate * 100).toFixed(2)}%`, '<0.1%', api.errorRate <= THRESHOLDS.api.errorRateMax, 'api-load.json');
} else {
  row('M5-03 接口性能', 'P95 / P99', '未采样', '—', false, 'api-load.json 缺失');
}
if (sse) {
  row('M5-04 SSE 首包', 'P95 / P99', `${sse.p95}ms / ${sse.p99}ms`, `≤${THRESHOLDS.sse.p95Ms}ms / ≤${THRESHOLDS.sse.p99Ms}ms`, sse.pass, 'sse-first-byte.json');
} else {
  row('M5-04 SSE 首包', 'P95 / P99', '未采样', '—', false, 'sse-first-byte.json 缺失');
}
if (queue) {
  row('M5-05 队列上限', '最大 running / 排队', `${queue.maxRunningObserved} / ${queue.maxQueuedObserved}`, 'running ≤8，第 9 个排队可查询', queue.pass, 'queue-limit.json');
} else {
  row('M5-05 队列上限', '最大 running / 排队', '未采样', '—', false, 'queue-limit.json 缺失');
}
if (editor) {
  for (const [size, value] of Object.entries(editor.sizes)) {
    row(`M5-06 编辑器输入 ${size} 字`, 'P95 / P99', `${value.summary.p95}ms / ${value.summary.p99}ms（${value.summary.count} 样本）`, `≤${value.limits.p95Ms}ms / ≤${value.limits.p99Ms}ms`, value.pass, 'editor-input.json');
  }
} else {
  row('M5-06 编辑器输入', 'P95 / P99', '未采样', '—', false, 'editor-input.json 缺失');
}
if (nav) {
  row('M5-07 千章首屏', 'P95', `${nav.firstRender.p95}ms`, `≤${THRESHOLDS.chapterNav.firstRenderP95Ms}ms`, nav.firstRender.p95 <= THRESHOLDS.chapterNav.firstRenderP95Ms, 'chapter-nav.json');
  row('M5-07 展开/折叠', 'P95', `${nav.toggle.p95}ms`, `≤${THRESHOLDS.chapterNav.expandP95Ms}ms`, nav.toggle.p95 <= THRESHOLDS.chapterNav.expandP95Ms, 'chapter-nav.json');
  row('M5-07 章节切换', 'P95', `${nav.switch.p95}ms`, `≤${THRESHOLDS.chapterNav.switchP95Ms}ms`, nav.switch.p95 <= THRESHOLDS.chapterNav.switchP95Ms, 'chapter-nav.json');
  row('M5-07 窗口化', '渲染行数 / 总章数', `${nav.renderedRows} / ${nav.scenario.chapters}`, '渲染行数 < 总章数', nav.virtualized, 'chapter-nav.json');
} else {
  row('M5-07 千章导航', 'P95', '未采样', '—', false, 'chapter-nav.json 缺失');
}

const hw = api?.hardware ?? hardware();
const pass = rows.every((item) => item.pass);
const markdown = `# M5 性能采样汇总（原始证据）

> 生成时间：${new Date().toISOString()}
> 环境：${hw.platform} / ${hw.cpu} / ${hw.cores} vCPU / ${hw.memoryGb} GB / Node ${hw.node}
> 数据来源：\`test-results/perf/m5/*.json\`；阈值唯一来源 \`tests/perf/m5/thresholds.mjs\`

| 项 | 指标 | 实测 | 门槛 | 结论 | 证据 |
| --- | --- | --- | --- | --- | --- |
${rows.map((item) => `| ${item.item} | ${item.metric} | ${item.value} | ${item.limit} | ${item.pass ? '通过' : '未通过'} | ${item.evidence} |`).join('\n')}

**总体：${pass ? '全部达标' : '存在未达标项'}**

## 采样说明

- 接口压测：50 并发 × 8 轮混合读/写（作品列表、章节目录、章节读取、章节重命名），预热 20 次；不含模型网络。
- SSE：Mock Provider 即时产出，30 次热启动采样，首包为第一个 SSE 事件到达。
- 编辑器：真实键盘事件 → ProseMirror DOM 变更（MutationObserver 回调，仅观察编辑器）→ 计时；每档 36 次按键，2k/10k/20k 段落数 ${THRESHOLDS.editor['2000'].paragraphs}/${THRESHOLDS.editor['10000'].paragraphs}/${THRESHOLDS.editor['20000'].paragraphs}。
- 千章：1,000 章（10 卷 × 100 章）数据集；首屏为章节树组件 render→commit，展开/折叠为点击到树 DOM 变更，切换为点击到 URL 更新后双帧。
`;

if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });
const file = resolve(OUT_DIR, 'summary.md');
writeFileSync(file, markdown);
process.stdout.write(markdown);
process.stdout.write(`\n汇总写入 ${file}\n`);
if (!pass) process.exitCode = 1;
