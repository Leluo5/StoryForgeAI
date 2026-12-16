#!/usr/bin/env node
// 手动分片执行器：接管 `vitest --shard <i>/<n>`。
//
// 为什么不用 vitest 内置 --shard：它是按路径哈希/序号取模的内部分配，当文件总数
// 不能被分片数整除（或排序边界）时，某些分片可能命中 0 个文件，于是抛
// "No test files found" 并以 exit 1 失败——`--shard 4/4` 在 145 文件下就会空转。
//
// 本脚本先静态列出全部测试文件，再按「序号 % 分片数 === 分片号 - 1」做 round-robin
// 切片：只要文件数 >= 分片数，每一片都必然非空，从机制上消除空分片。
//
// 为什么不能只信 `vitest list --filesOnly`：该命令的 stdout 是「进度式」输出，
// 同一行会被 \r + ANSI 光标控制反复重绘（即使在 CI 的管道里也可能出现行内 CR）。
// 旧实现只按 \n 切分、只去 ANSI 颜色码，遇到被重绘/拼接的行会把两个路径粘成一条
// 不可执行的分录：正则仍能匹配行尾路径，于是该行被当成「一个文件」传给 vitest，
// 实际匹配不到任何文件——表现为部分文件静默漏跑、另一些文件被重复执行
// （实测 229 条分录只覆盖 201 个唯一文件）。旧实现没有自检，所以一直没被发现。
//
// 现在做三件事：
//   1. 解析时同时按 \n 与 \r 切分、剥离完整 CSI 序列，再 trim；
//   2. 与文件系统的 include 模式（src/**/*.test.*、test/**/*.e2e-spec.*）交叉核对，
//      以文件系统枚举为准补齐 list 漏掉的文件，并 sort + 去重，保证确定性；
//   3. 启动自检：分片并集必须恰好等于枚举集合（无漏、无重、无交集、文件真实存在），
//      不满足直接非零退出，避免再次静默漏跑。
//
// 用法：
//   node scripts/run-tests-shard.mjs <index> <total>
// 环境变量：
//   SHARD_CWD     执行目录（默认 apps/api，测试文件路径相对它）
//   VITEST_CLI    vitest 调用方式（默认 "pnpm exec vitest"）
//   SHARD_STRICT  设为 1 时空分片视为失败（默认 0：空分片 exit 0 容忍）
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fatal(message) {
  console.error(`[shard] ${message}`);
  process.exit(1);
}

const [indexRaw, totalRaw] = process.argv.slice(2);
if (indexRaw === undefined || totalRaw === undefined) {
  fatal('用法：node scripts/run-tests-shard.mjs <index> <total>');
}
const index = Number(indexRaw);
const total = Number(totalRaw);
if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
  fatal(`非法分片参数 ${indexRaw}/${totalRaw}（要求 1<=index<=total）`);
}

const cwd = resolve(repoRoot, process.env.SHARD_CWD ?? 'apps/api');
const cliWords = (process.env.VITEST_CLI ?? 'pnpm exec vitest').split(/\s+/).filter(Boolean);
const strict = process.env.SHARD_STRICT === '1';
const shell = process.platform === 'win32';

// 关键覆盖：Nest AppModule 的 env.DATABASE_URL 是模块 import 时立即求值，
// 求值点在 e2e 文件内第一行覆盖 process.env.DATABASE_URL 之前（isolate:false 模块图跨文件缓存）。
// 必须在 spawn 前钉死 DATABASE_URL → 测试库端口 54333（根 .env 里 DATABASE_URL=5433/dev 未跑），
// 否则 TypeOrmModule 连 ECONNREFUSED 127.0.0.1:5433。
// 用 || 而非 ??：环境变量存在但为空串时（PowerShell 会话常见）也必须回退到测试库默认值。
// 空 DATABASE_URL 会让 env.ts 的 dotenv 把根 .env 的 5433/dev 端口填进来，e2e 连带 ECONNREFUSED。
const TEST_DB_URL = 'postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_test';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || TEST_DB_URL;

// 分片库命名与 test-database.ts 的 testDatabaseShard() 保持同一规则，
// 这里直接由脚本参数落定 CI_SHARD_INDEX/CI_SHARD_TOTAL，调用方（verify:m1 / CI）
// 即便没透传也不会退化成所有分片共用主库。
process.env.CI_SHARD_INDEX = String(index);
process.env.CI_SHARD_TOTAL = String(total);

// DATABASE_URL 必须指向本分片库：config/env 的 env 单例在模块 import 时求值并缓存，
// e2e 文件顶部的 process.env.DATABASE_URL 赋值发生在 import 之后、对缓存无效。
// 若这里仍留主库 storyforge_test，读 env.DATABASE_URL 的代码（AppDataSource /
// bootstrap-author）会写主库，而用例用 testDatabaseUrl() 查分片库，断言拿到 0 行。
const shardUrl = new URL(process.env.TEST_DATABASE_URL);
shardUrl.pathname = `/storyforge_test_shard_${index}_test`;
process.env.DATABASE_URL = shardUrl.toString();

function run(args, options = {}) {
  return spawnSync(cliWords[0], [...cliWords.slice(1), ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell,
    ...options
  });
}

// 与 apps/api/vitest.config.ts 的 test.include 保持一致；文件系统枚举是最终真源，
// 用于补齐 `vitest list` 被重绘行吞掉的条目。新增 include 规则时同步这里。
const INCLUDE_RULES = [
  { dir: 'src', pattern: /\.test\.[cm]?[jt]sx?$/i },
  { dir: 'test', pattern: /\.e2e-spec\.[cm]?[jt]sx?$/i }
];

function toPosix(path) {
  return path.split('\\').join('/');
}

function walkTests(dir, pattern, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      walkTests(full, pattern, out);
    } else if (pattern.test(entry.name)) {
      out.push(toPosix(relative(cwd, full)));
    }
  }
}

function enumerateFromFileSystem() {
  const files = [];
  for (const rule of INCLUDE_RULES) {
    walkTests(join(cwd, rule.dir), rule.pattern, files);
  }
  return files;
}

function parseListOutput(stdout) {
  // CSI 序列（颜色、擦除行、光标移动等）：ESC [ 参数 中间字节 终止字节
  const csi = /\u001b\[[0-?]*[ -/]*[@-~]/g;
  const fileLike = /\.(test|[a-z0-9-]*spec)\.[cm]?[jt]sx?$/i;
  const entries = [];
  let dropped = 0;
  for (const rawLine of (stdout ?? '').replace(csi, '').split(/\r?\n/)) {
    // 行内 CR 是重绘残留：同一物理行可能拼了多个路径，逐个拆开
    for (const part of rawLine.split('\r')) {
      const line = part.trim();
      if (!line) continue;
      if (fileLike.test(line)) entries.push(line);
      else dropped += 1;
    }
  }
  return { entries, dropped };
}

// 静态列文件（不执行测试）
const listed = run(['list', '--filesOnly']);
if (listed.status !== 0) {
  console.error(listed.stdout ?? '');
  console.error(listed.stderr ?? '');
  fatal('vitest list --filesOnly 失败，无法枚举测试文件');
}

const { entries, dropped } = parseListOutput(listed.stdout);
const listedFiles = [...new Set(entries)].sort();
const globFiles = [...new Set(enumerateFromFileSystem())].sort();
const listedSet = new Set(listedFiles);
const globSet = new Set(globFiles);

// 以文件系统为准并集：list 漏掉的补回来，list 多出来的（配置外条目）保留
const files = [...new Set([...listedFiles, ...globFiles])].sort();

if (files.length === 0) {
  fatal('未枚举到任何测试文件，检查 include 配置');
}

const missingFromList = globFiles.filter((file) => !listedSet.has(file));
const extraFromList = listedFiles.filter((file) => !globSet.has(file));
if (entries.length !== listedFiles.length) {
  console.warn(
    `[shard] 警告：vitest list 原始条目 ${entries.length} 条，去重后 ${listedFiles.length} 个（重复 ${entries.length - listedFiles.length} 条），已去重`
  );
}
if (missingFromList.length > 0) {
  console.warn(
    `[shard] 警告：vitest list 漏掉 ${missingFromList.length} 个文件，已按文件系统枚举补齐：${missingFromList.slice(0, 5).join(', ')}${missingFromList.length > 5 ? ' ...' : ''}`
  );
}
if (extraFromList.length > 0) {
  console.warn(
    `[shard] 警告：vitest list 含 ${extraFromList.length} 个 include 规则外条目（保留）：${extraFromList.slice(0, 5).join(', ')}${extraFromList.length > 5 ? ' ...' : ''}`
  );
}

// 自检 1：调度集合必须无重复且文件真实存在
if (files.length !== new Set(files).size) {
  fatal(`枚举集合存在重复（${files.length} 条 / ${new Set(files).size} 个唯一文件）`);
}
const missingOnDisk = files.filter((file) => !existsSync(resolve(cwd, file)));
if (missingOnDisk.length > 0) {
  fatal(`枚举到 ${missingOnDisk.length} 个不存在的文件：${missingOnDisk.slice(0, 5).join(', ')}`);
}

// round-robin 切片：第 index 片取序号满足 i % total === index - 1 的文件
const allSlices = Array.from({ length: total }, (_, shardIndex) =>
  files.filter((_, i) => i % total === shardIndex)
);
const slice = allSlices[index - 1];

// 自检 2：各分片并集恰好覆盖全部枚举文件，且两两无交集
const scheduled = allSlices.flat();
if (scheduled.length !== files.length) {
  fatal(`分片并集 ${scheduled.length} 条，与枚举文件数 ${files.length} 不一致`);
}
const scheduledSet = new Set(scheduled);
if (scheduledSet.size !== files.length) {
  fatal(`分片并集去重后 ${scheduledSet.size} 个，少于枚举文件数 ${files.length}（存在跨片重复）`);
}
if (globFiles.some((file) => !scheduledSet.has(file))) {
  fatal('分片并集未覆盖文件系统枚举出的全部测试文件');
}
const sizes = allSlices.map((items) => items.length);
if (files.length >= total && Math.max(...sizes) - Math.min(...sizes) > 1) {
  fatal(`分片大小不均衡：${sizes.join('/')}`);
}

console.log(
  `[shard] 枚举：list ${entries.length} 条 → 去重 ${listedFiles.length} 个；文件系统 ${globFiles.length} 个；丢弃非文件行 ${dropped} 条`
);
console.log(`[shard ${index}/${total}] 共 ${files.length} 个测试文件，本片分到 ${slice.length} 个（各片 ${sizes.join('/')}）`);

if (slice.length === 0) {
  if (strict) fatal(`分片 ${index}/${total} 未分配到任何文件（SHARD_STRICT=1）`);
  console.log('[shard] 本片为空，跳过执行（exit 0）');
  process.exit(0);
}

const executed = run(['run', ...slice], { stdio: 'inherit' });
process.exit(executed.status ?? 1);
