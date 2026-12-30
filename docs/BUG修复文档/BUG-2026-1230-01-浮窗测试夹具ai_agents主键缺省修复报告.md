# BUG 修复报告：BUG-2026-1230-01 · 浮窗测试夹具 ai_agents 主键缺省

> 版本：v1.0 · 状态：已修复并验证（2026-12-30）
> 所属阶段：测试基础设施 · Agent 任务浮窗（P1–P4）系列
> 缺陷编号：BUG-2026-1230-01 · 严重度：高（P1，阻塞 main 必需检查）

---

## 一、缺陷概述

CI「单元与 API E2E 测试（vitest） (1)」分片中，`apps/api/src/agent-task/agent-task-session.service.test.ts` 全部 12 个用例稳定失败，报错：

```text
QueryFailedError: null value in column "id" of relation "ai_agents" violates not-null constraint
```

自 2026-12-28 浮窗 P1 合入起，`main` 分支 push 触发的 CI 连续 6 次红灯（run 52262016934、52265601190、52270081327、52553638593、52662094535、52670345586），失败形态一致。

## 二、复现步骤

本地启动 PostgreSQL（`docker compose -f infra/docker-compose.yml up -d`，端口 5433）后执行：

```powershell
pnpm --filter @storyforge/contracts build
pnpm --filter @storyforge/api exec vitest run src/agent-task/agent-task-session.service.test.ts
```

修复前稳定复现：12 failed / 12，报错与 CI 完全一致，失败栈定位在测试辅助函数 `createAgent`（`agent-task-session.service.test.ts:28`）。

## 三、根因

三个条件同时成立：

1. 迁移 `1760200000000-agent-config-base.ts` 建表 `ai_agents` 时主键为 `id uuid PRIMARY KEY`，**未设数据库端默认值**；
2. 实体 `AgentEntity` 使用 `@PrimaryGeneratedColumn('uuid')`，TypeORM 在 PostgreSQL 上插入时省略 `id` 列、依赖数据库默认值生成，应用层不会自动生成；
3. 浮窗系列测试（2026-12-28 新增）的夹具 `createAgent` 直接 `repo.create({ author_id, name, ... })` 未显式传 `id`。

生产代码路径不受影响：`agent.service.ts` 的 `ensureDefaultAgent` / `createAgent` 均显式 `agent.id = randomUUID()`（第 132 行）；全仓其余 20 余处测试夹具（`writing-fixture.ts`、`model-resolution.service.test.ts`、`collab-task.service.test.ts`、`agent-version.service.test.ts` 等）同样显式传 `id: randomUUID()`——浮窗夹具是唯一漏网点，因此其余表/用例均正常。

## 四、最小修复方案

两个候选口径：

| 方案 | 内容 | 取舍 |
| --- | --- | --- |
| A. 新增迁移补默认值 | `ALTER TABLE ai_agents ALTER COLUMN id SET DEFAULT gen_random_uuid()` | 需登记迁移记录 + 空库双跑验证，仅为迁就一个测试夹具而变更生产 DDL |
| B. 测试夹具补显式 id | `createAgent` 补 `id: randomUUID()` | 与全仓夹具与生产代码口径完全一致，一行改动 |

选择 **方案 B**：根因是浮窗夹具违反了「应用层生成 uuid 主键」的全仓既有惯例，而非 schema 缺陷（仓库内带 `DEFAULT gen_random_uuid()` 与不带的表两种写法并存，但所有插入路径均显式传 id）。

实际改动（`apps/api/src/agent-task/agent-task-session.service.test.ts`）：

- 顶部补 `import { randomUUID } from 'node:crypto';`
- `createAgent` 的 `repo.create({...})` 补 `id: randomUUID()`

不改业务代码、不改迁移、不改表结构、不改既有断言。

## 五、验证证据

修复后（本分支本地实测，2026-12-30）：

```text
pnpm --filter @storyforge/api exec vitest run src/agent-task/agent-task-session.service.test.ts
Test Files  1 passed (1)
     Tests  12 passed (12)

pnpm --filter @storyforge/api exec vitest run src/agent-task
Test Files  10 passed (10)
     Tests  92 passed (92)
```

全仓盘查结论：`ai_agents` 直接插入点仅此一处缺 id（生产路径与其余夹具均已显式生成），无同类漏网。

## 六、边界与遗留

本修复只恢复「单元与 API E2E (1)」分片绿灯。2026-12-30 CI（run 52670345586）上其余失败簇不在本报告范围，需按 BUG 流程另行处理：

- `module-layout` 系列 `aria-expanded` 断言失败（疑与 a11y 提交相关）与 `works-page.test.tsx` spy 断言失败；
- E2E 分片 (4) `model-curl.e2e-spec.ts` 5 个用例失败；
- 浏览器 E2E：`agents` / `dark-knowledge` 无障碍违规阻断及若干可见性断言失败。
