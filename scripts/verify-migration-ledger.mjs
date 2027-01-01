/**
 * 只读校验：迁移注册表 ↔ 数据库迁移记录 §2 清单一致（07 协作与治理 T5.4）。
 *
 * - 解析 apps/api/src/database/data-source.ts 的迁移 import 列表（时间戳 + 文件名 slug），
 *   并核对 migrations: [...] 数组的类名条数与 import 数一致（防「导入未登记」）；
 * - 解析 docs/07-上线与运维/数据库迁移记录.md §2 表格的时间戳列；
 * - 双向差集非空或计数不一致时打印差异并 exit 1，一致时 exit 0。
 *
 * 只读两个文件，不写任何东西；不改数据库。用法：
 *   node scripts/verify-migration-ledger.mjs
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataSourcePath = path.resolve(root, 'apps/api/src/database/data-source.ts');
const ledgerPath = path.resolve(root, 'docs/07-上线与运维/数据库迁移记录.md');

const dataSource = readFileSync(dataSourcePath, 'utf8');
const ledger = readFileSync(ledgerPath, 'utf8');

// 注册表：data-source.ts 对每个迁移文件的唯一 import（未登记的 import 会被 lint unused 拦下）
const registry = new Map();
for (const match of dataSource.matchAll(
  /^import \{ [A-Za-z0-9_]+ \} from '\.\/migrations\/(\d+)-([a-z0-9-]+)';$/gm
)) {
  registry.set(match[1], match[2]);
}

// migrations: [...] 数组本体（6 空格缩进的类名条目）；与 import 数对照，防「导入未登记」
const arrayStart = dataSource.indexOf('migrations: [');
const arrayEnd = dataSource.indexOf(']', arrayStart);
const arrayEntries = (
  dataSource.slice(arrayStart, arrayEnd).match(/^      [A-Za-z0-9_]+,?$/gm) ?? []
).length;

// 台账 §2 表格行：| # | 时间戳 | 类名 | …（16 / 17 行的时间戳与类名带 **粗体** 标记，允许）
const ledgerRows = new Map();
for (const match of ledger.matchAll(/^\| (\d+) \| \*{0,2}(\d+)\*{0,2} \| \*{0,2}([A-Za-z0-9_]+)\*{0,2} \|/gm)) {
  ledgerRows.set(match[2], { no: match[1], className: match[3] });
}

const problems = [];
if (registry.size === 0) problems.push('data-source.ts 未解析到任何迁移 import（正则或文件位置变了？）');
if (arrayEntries !== registry.size) {
  problems.push(`data-source.ts：import ${registry.size} 条，migrations 数组 ${arrayEntries} 条，数量不一致`);
}

const missingInLedger = [...registry.keys()].filter((ts) => !ledgerRows.has(ts));
const unknownInLedger = [...ledgerRows.keys()].filter((ts) => !registry.has(ts));
for (const ts of missingInLedger) problems.push(`台账 §2 缺登记：${ts}-${registry.get(ts)}`);
for (const ts of unknownInLedger) {
  problems.push(`台账 §2 多登记（注册表无此时间戳）：${ts}-${ledgerRows.get(ts).className}`);
}
// 时间戳重复登记（同一行被两处重复维护）也会破坏 # 列的连续性，一并拦下
const ledgerCount = Number([...ledgerRows.values()].map((row) => row.no).sort((a, b) => a - b).pop() ?? 0);
if (ledgerRows.size !== ledgerCount) {
  problems.push(`台账 §2 行号不连续：共 ${ledgerRows.size} 行，最大行号 ${ledgerCount}`);
}

if (problems.length > 0) {
  console.error(`迁移台账校验失败（注册表 ${registry.size} 条 vs 台账 ${ledgerRows.size} 条）：`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`迁移台账一致：注册表与 数据库迁移记录 §2 各 ${registry.size} 条，行号连续。`);
