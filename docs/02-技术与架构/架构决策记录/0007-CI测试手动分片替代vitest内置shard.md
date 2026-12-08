# ADR-0007：CI 测试手动分片替代 vitest 内置 --shard

> 日期：2026-12-08 · 状态：已采纳（2026-12-08，技术负责人确认）
> 类型：架构决策记录（ADR）
> 适用范围：研发、CI
> 维护：02-技术与架构/架构决策记录｜关联：[ADR-0006 CI测试串行执行与分片方案否决](./0006-CI测试串行执行与分片方案否决.md)、[目录结构](../目录结构.md)、[技术栈](../技术栈.md)
> 权威口径：本文记录「为什么改用手动分片」「如何切片」「与 ADR-0006 否决结论的关系」三条结论。一经采纳不改写；如需变更，新增 ADR 并链接本记录。

---

## 一、状态

**已采纳（2026-12-08）**：

1. CI 的 api-e2e matrix 分片**不再使用** `vitest --shard <i>/<n>`，改用手动分片脚本 [scripts/run-tests-shard.mjs](file:///E:/workspace_trae/StoryForgeAI/scripts/run-tests-shard.mjs)。
2. 切片方式：`vitest list --filesOnly` 静态枚举全部测试文件 → 「序号 % 分片数 === 分片号 - 1」round-robin 分配。**只要文件数 ≥ 分片数，每片必然非空**，从机制上消除空分片。
3. 与 ADR-0006 的关系：0006 否决的是「**按 `VITEST_POOL_ID` 把 fork 映射到分片库**」的进程内分片；本方案的分片发生在**进程外**（先切文件列表、再起独立 vitest 进程），不依赖任何 Vitest 内部 poolId 语义，0006 的三条否决根因对本方案均不成立。0006 结论不改写。

---

## 二、背景

CI api-e2e job 按 `matrix.shard: [1,2,3,4]` 并行 4 片。上一版直接用 `vitest --shard 4/4`，在 145 个测试文件（117 个 `src/**/*.test.ts` + 28 个 `test/**/*.e2e-spec.ts`）下末片命中 0 个文件，Vitest 抛 `No test files found` 并以 exit 1 失败——**空片不是测试挂了，是分片机制本身会产出空集**。

内置 `--shard` 的分配是 Vitest 内部实现（按路径序号取模），文件数不能被分片数整除时边界行为不可控，无法通过调参保证「每片非空」。

---

## 三、决策

### 3.1 手动分片脚本

`scripts/run-tests-shard.mjs <index> <total>`（1-based）：

1. 在 `SHARD_CWD`（默认 `apps/api`）下执行 `vitest list --filesOnly` 枚举全部测试文件（ANSI 清洗后按 `/\.(test|[a-z0-9-]*spec)\.[cm]?[jt]sx?$/i` 过滤——注意不能写 `\.(test|spec)\.`，会漏掉 `e2e-spec.ts` 里连字符前缀的 28 个文件，实测踩过）。
2. round-robin 切片：`files.filter((_, i) => i % total === index - 1)`。
3. 空片默认 `exit 0` 容忍；`SHARD_STRICT=1` 时视为失败。枚举失败 fatal。
4. `vitest run <files...>` 执行，退出码原样透传。

环境变量：`SHARD_CWD` / `VITEST_CLI`（默认 `pnpm exec vitest`）/ `SHARD_STRICT`。

### 3.2 CI 接入

`ci.yml` matrix `shard: [1,2,3,4]`，api-e2e job 经 `pnpm verify:m1`（`M1_STAGES: api-e2e`、`M1_API_SHARD: ${{ matrix.shard }}/4`）触发；[scripts/verify-m1.mjs](file:///E:/workspace_trae/StoryForgeAI/scripts/verify-m1.mjs) 检测到 `M1_API_SHARD` 时把 `api-e2e` 检查项路由为 `node scripts/run-tests-shard.mjs <index> <total>`。

分片索引同时驱动分片库命名（`CI_SHARD_INDEX`/`CI_SHARD_TOTAL` → `storyforge_test_shard_<i>_test`，1-based，见 [apps/api/test/test-database.ts](file:///E:/workspace_trae/StoryForgeAI/apps/api/test/test-database.ts)）：**同一分片号派生文件集合与库名，二者稳定对应**。

### 3.3 分片内仍串行、分片间靠库隔离

- 分片进程内：`fileParallelism: false` + `singleFork: true` 不变，`writing-fixture` 的「单库串行」前提在**每片各自的库**上继续成立。
- 分片进程间：各自独占一个 `*_shard_<i>_test` 库，legacy 两文件的隔离库机制（ADR-0006 改动二）继续生效，`pg_advisory_lock` 只在片内互斥。双分片并行实测零死锁。

### 3.4 NODE_ENV 对齐

本地经 `pnpm verify:m1` 路由时，根 `.env` 的 `NODE_ENV=development` 会被 `dotenv/config` 预载进子进程，而 Vitest 只补「未设置」的 `NODE_ENV`，导致 env 单例里 `KNOWLEDGE_TAG_V2`/`KNOWLEDGE_INJECTION` 的「测试默认开」被关掉（`tag-suggestions.controller.test.ts` 报 503）。verify-m1 的 `testEnv` 显式钉死 `NODE_ENV: 'test'`，与 CI job 级配置对齐。

### 3.5 DATABASE_URL 必须钉到本分片库

`config/env` 的 env 单例在**模块 import 时**求值并缓存，e2e 文件顶部的 `process.env.DATABASE_URL = databaseUrl` 赋值发生在 import 之后，对已缓存的 env 无效（isolate:false 下模块图跨文件共享）。因此分片进程里 `env.DATABASE_URL` 只能由**进程启动前**的环境决定：

- `run-tests-shard.mjs` 自己落定 `CI_SHARD_INDEX`/`CI_SHARD_TOTAL`（调用方漏传也不会退化成共用主库），并把 `DATABASE_URL` 按同一命名规则派生为 `storyforge_test_shard_<index>_test`，同时用 `||` 而非 `??` 兜住空串。
- 否则，读 `env.DATABASE_URL` 的代码（`AppDataSource`、`bootstrap-author`）会连主库 `storyforge_test`，而用例用 `testDatabaseUrl()` 查分片库，实测 [apps/api/test/bootstrap-author.e2e-spec.ts](file:///E:/workspace_trae/StoryForgeAI/apps/api/test/bootstrap-author.e2e-spec.ts) 断言拿到 `expected [] to have a length of 1`——**写入与校验落在两个库上**。

---

## 四、实测

### 4.1 切片结果（145 个文件）

| 分片 | 本片文件数 | 结果 |
| --- | --- | --- |
| 1/4 | 37 | `37 passed`，exit 0 |
| 2/4 | 36 | `36 passed`，exit 0 |
| 3/4 | 36 | `36 passed`，exit 0 |
| 4/4 | 36 | `36 passed`，exit 0 |
| 合计 | **145** | 全绿，无重复无遗漏（round-robin 按 `i % total === index - 1` 取模） |

验证命令（在仓库根执行，无需手动注入任何环境变量，脚本自设 `NODE_ENV` / `CI_SHARD_*` / `DATABASE_URL`）：

```bash
node scripts/run-tests-shard.mjs <index> 4   # index = 1..4，逐片执行
```

### 4.2 过程中发现并修复的跨库错位

首次验证时 shard2 出现 `1 failed | 35 passed`，失败用例为 `test/bootstrap-author.e2e-spec.ts`，断言 `expected [] to have a length of 1`。

根因（见 §3.5）：分片进程 `DATABASE_URL` 仍是主库 `storyforge_test`，用例却用 `testDatabaseUrl()` 查分片库——`bootstrapAuthor()` 写主库，断言在分片库查，得到 0 行。修复为脚本派生 `DATABASE_URL = storyforge_test_shard_<index>_test` 后，同分片同一批用例转为全绿。

### 4.3 本地执行方式说明

4 片在**本机串行逐片**执行（每片独立 `node scripts/run-tests-shard.mjs <i> 4`）。此前尝试 4 片同时执行时，legacy 两文件的隔离库 `CREATE/DROP DATABASE` 与另外 3 片的迁移共抢同一 PG 实例，出现过 `Hook timed out in 120000ms`（已把两文件 hook 超时由默认 30s 抬到 120s），属本机共享 PG 的资源争用，非分片机制问题。CI 的 4 个 matrix job 各自独立 runner 与独立 PG 实例，不存在该争用。

**2026-12-08 补充实测（4 片本机真并发）**：4 片同时执行的结果为 shard3/4 各 `36 passed` 全绿、shard1/2 各 1 个 e2e 文件失败——失败形态均为 `beforeAll` 的 `Hook timed out in 30000ms`（AppModule 启动在争用下超时），失败文件 [test/selection-task.e2e-spec.ts](file:///E:/workspace_trae/StoryForgeAI/apps/api/test/selection-task.e2e-spec.ts)、[test/plot-room-sync.e2e-spec.ts](file:///E:/workspace_trae/StoryForgeAI/apps/api/test/plot-room-sync.e2e-spec.ts) 在本机空闲后**串行复跑各自全绿**（11/11、7/7），确认是资源争用而非分片机制或代码回归。当时本机还同时运行着另一项目（video-management-platform-group）的 vitest 全量测试（20+ 子进程），与 4 片争抢同一 CPU/PG，是本次超时的直接诱因之一。结论不变：**本机 4 片真并发不可作为验收口径，CI 的独立 runner 并行才是本方案的目标形态。**

### 4.4 未覆盖项

- 4 片**真并发**的本机端到端全绿（受本机单 PG 实例限制 + 外部进程争用，两次尝试均未取得；失败用例已逐一串行复跑排除真实回归）。
- 分片报告合并（`--reporter=blob` + `--merge-reports`）为可选后续，未授权落地。

---

## 五、后果

### 5.1 正面

- 空分片问题从机制上消除（round-robin + 文件数 ≥ 分片数）。
- 分片分配是本地纯函数，可复现、可静态核对，不依赖 Vitest 内部实现。
- 0006 的「共享单库 → 必须串行」约束仍然守住了：只是把「一个大库串行」变成「N 个小库各自串行」。

### 5.2 负面 / 成本

- 多维护一个脚本（约 80 行），且过滤正则与 `include` 配置需保持同步。
- 分片报告分散在 4 个 job，暂无合并汇总（`--reporter=blob` + `--merge-reports` 为可选后续，未授权落地）。

---

## 六、验证方式

1. 本地 4 分片逐片执行全绿，四片文件数 37/36/36/36、合计 145，无重复无遗漏（见 §四）。
2. `--shard 4/4` 旧路径不再出现在 `ci.yml`。
3. 分片库命名 1-based：4/4 是合法最后一片（`test-database.ts` 区间校验 `[1, total]`）。

---

*本文为 ADR 已采纳稿（2026-12-08）；手动分片替代 vitest 内置 --shard。ADR-0006 的 poolId 分片否决结论保持不变——本方案是进程外文件切片，机制不同。*
