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
// 用法：
//   node scripts/run-tests-shard.mjs <index> <total>
// 环境变量：
//   SHARD_CWD     执行目录（默认 apps/api，测试文件路径相对它）
//   VITEST_CLI    vitest 调用方式（默认 "pnpm exec vitest"）
//   SHARD_STRICT  设为 1 时空分片视为失败（默认 0：空分片 exit 0 容忍）
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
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

// 静态列文件（不执行测试）
const listed = run(['list', '--filesOnly']);
if (listed.status !== 0) {
  console.error(listed.stdout ?? '');
  console.error(listed.stderr ?? '');
  fatal('vitest list --filesOnly 失败，无法枚举测试文件');
}

// 去掉 ANSI 颜色码，只保留看起来像测试文件的行。
// 注意：不能写 `\.(test|spec)\.` —— 它要求 test/spec 前是字面点号，
// 而 `test/*.e2e-spec.ts` 里 spec 前是连字符，会被整批漏掉（实测漏 28 个 e2e 文件）。
const ansi = /\u001b\[[0-9;]*m/g;
const files = (listed.stdout ?? '')
  .replace(ansi, '')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => /\.(test|[a-z0-9-]*spec)\.[cm]?[jt]sx?$/i.test(line));

if (files.length === 0) {
  fatal('未枚举到任何测试文件，检查 include 配置');
}

// round-robin 切片：第 index 片取序号满足 i % total === index - 1 的文件
const slice = files.filter((_, i) => i % total === index - 1);
console.log(`[shard ${index}/${total}] 共 ${files.length} 个测试文件，本片分到 ${slice.length} 个`);

if (slice.length === 0) {
  if (strict) fatal(`分片 ${index}/${total} 未分配到任何文件（SHARD_STRICT=1）`);
  console.log('[shard] 本片为空，跳过执行（exit 0）');
  process.exit(0);
}

const executed = run(['run', ...slice], { stdio: 'inherit' });
process.exit(executed.status ?? 1);
