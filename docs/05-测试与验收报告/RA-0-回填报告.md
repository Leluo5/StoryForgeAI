# RA-0 回填报告（T06）

- 任务：W29 RA-0 T06 `ai_agents.character_id` 回填与映射消费
- 执行日期：2026-12-08
- 数据库：开发库 `postgresql://storyforge:storyforge@127.0.0.1:5433/storyforge`
- 结论：**G4 通过**（未匹配 0，脚本幂等可重复执行）

## 一、回填脚本

脚本：`scripts/ra0-agent-character-backfill.sql`

结构（与技术方案 §7.2、迁移 `1762200000000` ③ 同口径）：

1. before 计数：`role_id IS NOT NULL` 的 total / filled / unfilled
2. 三段 UPDATE（均带 `a.character_id IS NULL` 幂等守卫，不改 `updated_at`）：
   - ① direct：`characters.id = role_id` 且同作品、`status <> 'merged'`
   - ② legacy：`legacy_id_map(domain='character')` 映射且同作品
   - ③ merged：`status='merged'` 解析 `merged_into_id`，目标同作品
3. after 计数
4. 未匹配清单：`role_id` 有值且 `character_id` 为空，按 `created_at` 排序
5. `legacy_id_map(domain='character')` 行数，与 T01 映射表 CSV 交叉核对

用法：

```powershell
Get-Content scripts\ra0-agent-character-backfill.sql -Raw |
  docker compose -f infra/docker-compose.yml exec -T postgres psql -U storyforge -d storyforge -v ON_ERROR_STOP=1
```

## 二、回填前后计数（实测）

| 指标 | before | after |
| --- | --- | --- |
| `role_agents_with_role`（`kind='role_agent' AND role_id IS NOT NULL`） | 0 | 0 |
| `filled`（已回填 `character_id`） | 0 | 0 |
| `unfilled`（未回填） | 0 | 0 |

三段 UPDATE 执行结果：均为 `UPDATE 0`。

## 三、未匹配清单（G4）

未匹配行数：**0**（`role_id` 有值且 `character_id` 为空的 role_agent 不存在）。

无需人工处理记录。

## 四、映射表交叉核对

| 来源 | 行数 |
| --- | --- |
| T01 `RA-0-角色映射表.csv` | 100 |
| `legacy_id_map WHERE domain='character'`（实测 `map_rows`） | 100 |

一致。

## 五、新 role_agent 写入与查询验证

- 解析入口：`apps/api/src/agent/agent-character-identity.ts` `resolveCharacterId()`，三段顺序与回填 SQL 一致，未匹配返回 `null`。
- 写入点：`AgentProvisionService.bindRoles` / `resetRoleDefaultFlow`、`AgentService.createAgentV2`。
- 查询：`AgentService.toAgent` 响应暴露 `character_id`；契约 `agentSchema.character_id: id.nullable().default(null)`。
- e2e：`apps/api/test/agent-mgmt.e2e-spec.ts` 新增用例覆盖 direct / legacy / merged / 未匹配（null）四种角色身份 + 详情查询返回，**15/15 通过**。

## 六、前置缺陷修复（T06 e2e 首次暴露）

- 现象：`bind-roles` 创建 role_agent 报 500，根因 `UNIQUE (author_id, name)` 与克隆步骤名冲突 → 23505 被 `save().catch` 静默吞掉 → 事务中止 → 下一条 INSERT 报 `25P02`。
- 修复：迁移 `1762300000000-agent-name-unique-legacy` 收窄为 `kind='legacy'` 部分唯一索引；V1 应用层同名 409 校验不变。
- 登记：技术方案「十、风险与开放问题」第 15 行。

## 七、CI 门禁

| 检查 | 结果 |
| --- | --- |
| `pnpm run lint` | 通过 |
| `pnpm run build` | 通过 |
| 全量 `pnpm vitest run` | 通过（全绿） |
| `agent-mgmt.e2e-spec.ts` 定向 | 15/15 |
| `contracts/src/agent-config.test.ts` 定向 | 29/29 |
