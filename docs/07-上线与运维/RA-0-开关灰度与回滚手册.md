# RA-0 开关、灰度与回滚手册（T08）

- 任务：W29 RA-0 T08 开关、灰度、回滚演练
- 执行日期：2026-12-09
- 关联：[RA-0 技术方案](../02-技术与架构/角色档案双层模型与身份映射技术方案.md) §5（读取层）、§7.3（回滚）、[RA-0 验收报告](../05-测试与验收报告/RA-0-验收报告.md)
- 产出清单：本手册（开关说明 §一、灰度步骤 §二、回滚演练记录 §三）

## 一、开关说明

| 项 | 内容 |
| --- | --- |
| 环境变量 | `CHARACTER_PROFILE_LINKING` |
| 定义位置 | `apps/api/src/config/env.ts`（zod：`enum(['true','false']).optional().default('false')`） |
| 默认值 | **false（关）**——不开任何 env 即为基线行为 |
| 解析方式 | 显式 `'true'`/`'false'` 转布尔；不用 coerce（避免 `'false'` 字符串被 coerce 成 true） |
| 作用范围 | 读取层合并视图（`CharacterProfileResolver`）：true 时 `linked` 行按「覆盖 > 全局档案 > 现有列」合并返回 |
| 关闭时行为 | resolver 第一行即 `if (!env.CHARACTER_PROFILE_LINKING) return`——零额外 SQL、响应无 `profile_source` 与扩展字段，50 端点与改造前逐字段一致（R0-1） |
| 不受开关影响 | 迁移加列（P1）、回填（P4）、回滚脚本（§三）；写路由分流按行 `profile_mode` 判断，与开关无关 |
| 修改方式 | 改部署环境变量后**重启 API 进程**（env 在启动时解析，运行时不热更新） |

开关两组验证结果（T07）：关闭组与开启组 e2e 各 8 用例全绿；性能基准两组 P95 均 ≤ 14ms（门禁 1000ms）。

## 二、灰度步骤

前置：迁移已 up（P1）、回填已完成且未匹配清单为 0（P4，见 [RA-0 回填报告](../05-测试与验收报告/RA-0-回填报告.md)）、T07 全量 CI 绿。

| 步骤 | 操作 | 门禁 / 回退条件 |
| --- | --- | --- |
| G0 基线确认 | 不设 `CHARACTER_PROFILE_LINKING`（或显式 `false`），跑全量 CI + 浏览器冒烟 | 全绿才继续；这是回退目标态 |
| G1 开关打开（预发） | 预发环境设 `CHARACTER_PROFILE_LINKING=true`，重启 API | linking e2e 16 用例 + 冒烟 11/11 通过 |
| G2 数据试点 | 单作品试点链接（1–5 个角色切 `linked`），观察读取/写入分流 | 异常即关开关（无需动数据，读取立即回基线） |
| G3 生产打开 | 生产设 `true`，重启；先只读观察 ≥ 1 个使用周期 | 监控 error 日志与 board P95（门禁 ≤1s） |
| G4 推广链接 | 逐步扩大链接范围（RA-3 批量链接不在本任务范围） | 未匹配/投诉走人工清单，不阻塞 detached 基线 |
| G5 收尾 | 确认无回滚需求后，才考虑删列（技术方案 §7.3 第 3 步，须先确认无 linked 行） | **删列是不可逆点，单独评审** |

关键原则：**开关是读取层闸门，回滚第一步永远是关开关**——关掉后所有读取立即回到现有列，无论数据处于什么状态；数据层回滚（§三）只在确认要彻底退出双层模型时执行。

## 三、回滚演练记录

### 3.1 回滚脚本

`scripts/ra0-linking-rollback.ts`（tsx 直跑，单事务，幂等）：

```powershell
# 1. 关开关（部署侧 env，重启进程）
$env:CHARACTER_PROFILE_LINKING='false'

# 2. 演练/预演（只读）
$env:DATABASE_URL='<目标库>'
pnpm --filter @storyforge/api exec tsx ../../scripts/ra0-linking-rollback.ts --dry-run

# 3. 执行（可选 --work <workId> 单作品灰度回滚）
pnpm --filter @storyforge/api exec tsx ../../scripts/ra0-linking-rollback.ts
```

处理逻辑：对每条 `profile_mode='linked'` 行，用 `CharacterProfileResolver`（临时开开关）算出合并视图 → 按 `character.entity.ts` 列长截断（identity 80 / personality 2000 / gender 16 / age_band 40 / 其余 80 / experience text 不截）→ 快照写回现有列 → 切 `detached`。`knowledge_entries` 全局档案不动，原文完整保留。

设计取舍（详见脚本头注释）：
- `profile_overrides`、`profile_linked_at` **保留**（detached 读取忽略，便于重新链接与审计）；
- `source_character_id` **置 NULL**——受库约束 `ck_characters_profile_mode` 强制（detached 行不允许来源 id），原值逐行打印留痕；此点与技术方案 §7.3 原文「新列保留但不再使用」的表述差异已在 §7.3 补充说明；
- aliases 并集不写入别名列（回滚不产生新数据）；`name` 不参与合并（ADR-0004 决策 7）；
- 扩展字段（background 等 7 个）无列可落，原文保留在全局档案。

### 3.2 演练环境与步骤

- 环境：测试库 `127.0.0.1:54333/storyforge_test`（容器 storyforge-pg-test，迁移已 up），模拟预发
- 数据：造 3 条 linked 角色（含超长覆盖 gender 32 字符、identity 92 字符、无来源行）+ 对应全局档案与别名
- 步骤：dry-run 预演 → 真实执行 → DB 核对 → 幂等重跑 → 清理

### 3.3 演练结果

| 检查项 | 期望 | 实际 | 结果 |
| --- | --- | --- | --- |
| dry-run | 不写库，打印逐行快照与截断预告 | `mode=DRY-RUN`，逐行摘要含「解析截断: identity / 截断: gender / 跳过: aliases×2」 | ✅ |
| 执行计数 | linked 全部切 detached | `linked=3 → after linked=0，切换 detached=3，快照写回=2`，exit 0 | ✅ |
| 截断核对 | resolver 截 92→80；脚本按列截 gender 32→16 | identity=80、gender=16、age_band=36 未误截 | ✅ |
| 合并快照 | personality/experience 落全局合并值 | 与 resolver 合并视图一致 | ✅ |
| 约束冲突处理 | detached 行 `source_character_id` 必须 NULL | 2 行置 NULL（原值摘要留痕），3 行 `profile_overrides`/`profile_linked_at` 保留 | ✅ |
| 全局档案 | 不动 | knowledge_entries 1 条原文未变 | ✅ |
| 别名 | 不新增 | 别名仍 1 行 | ✅ |
| 幂等重跑 | linked=0，exit 0 | 第二次执行 `linked=0`，无报错 | ✅ |
| 清理 | 残留 0 | chars/entries/works/authors/left=0，linked=0 | ✅ |

- 证据日志：`$env:TEMP\ra0-t08-drill.txt`（演练全流程输出）
- 演练结论：**回滚语义与技术方案 §7.3 一致**——合并结果按列长截断后快照回现有列、切 detached、全局档案不丢输入；`source_character_id` 因库约束置 NULL 是已知差异（见 3.1）。

### 3.4 回滚后冒烟（T08-D）

回滚演练完成后执行全量 CI（含 50 端点回归、linking e2e 开关关闭组、F11 e2e），结果见 §四。

## 四、验证汇总

| 项 | 结果 |
| --- | --- |
| 开关默认关 | env.ts `.default('false')`，未设变量即基线 ✅ |
| 关闭时行为回基线 | T07 linking e2e 开关关闭组 + 全量 311 文件回归 ✅ |
| 回滚：截断快照回现有列 + 切 detached | 演练 3/3 行通过，幂等 ✅ |
| 回滚后 50 端点冒烟（T08-D） | 演练后全量 CI：Test Files 312 passed / Tests 3024 passed（含 50 端点回归、linking e2e 开关关闭组、F11 e2e），CI_EXIT=0 ✅ |
| typecheck / lint / build | 同一轮 CI 全绿 ✅（证据日志 `$env:TEMP\ra0-t08-ci-postdrill.txt`） |

## 五、遗留与边界

- `source_character_id` 在 detached 行无法保留（库约束），需要长期审计来源须先改约束或加审计列——已登记，不阻断回滚；
- 本手册不覆盖：删列（G5 单独评审）、RA-3 批量链接、预发环境真实开关操作（需部署侧执行）。
