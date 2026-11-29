# AI 任务与修订数据模型基线

> 版本：v1.0 · 状态：生效（2026-11-29）
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：技术文档（数据模型）
> 适用范围：`ai_tasks` / `ai_task_events` / `revision_sets` 三张表的**合并后现行结构**，供新增 AI 任务类型（scope）时复用
> 维护：02-技术与架构｜关联：[数据结构设计](./数据结构设计.md)、[M3a 技术方案](../04-功能交付档案/M3a-AI创作基座/02-技术方案.md)、[M2 技术方案](../04-功能交付档案/M2-变更协作/02-技术方案.md)、[M3c-1 技术方案](../04-功能交付档案/M3c-1-剧情/02-技术方案.md)、[M-Ed 契约与迁移清单](../04-功能交付档案/M-Ed-1-2-选区菜单与AI内联/契约与迁移清单.md)

---

## 一、为什么需要这份基线

这三张表由五个里程碑**分次叠加**而成：M3a 建表、M3c-1 加 `scope` 并放开 `chapter_id`、M3c-2 扩 `character`、F11 加 `channel` 与 `role_profile`。要回答「现在 `ai_tasks` 有哪些列」，得读完四份技术方案再自己合并。

M-Ed-1/2 的契约核对就因此踩了三个坑：漏 `role_profile`、漏事件 `type` 的 `candidate`、把 `revision_sets.operations` 误当成独立表。本文把合并结果固化，并附扩展约定，避免重复踩。

**权威口径**：本文描述「按迁移叠加后的现行结构」。单个迁移的**变更理由**仍看各自档案；**若代码与本文不一致，以代码为准并回写本文**。

---

## 二、`ai_tasks`（AI 任务）

### 2.1 列

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | uuid | PK，`gen_random_uuid()` | 任务标识 |
| `idempotency_key` | varchar(128) | 非空，UNIQUE | 幂等键，同键只保留一个有效任务 |
| `work_id` | uuid | FK `works(id)` CASCADE | 所属作品 |
| `chapter_id` | uuid | FK `chapters(id)` CASCADE，**可空**（M3c-1 起） | 所属章节；剧情/角色类任务为空 |
| `scope` | varchar(16) | 非空，默认 `chapter`，CHECK 见 §2.3 | 任务作用域 |
| `tool` | varchar(40) | 非空 | 工具标识（`continue` / `plot_derivation` / `selection_rewrite` …） |
| `agent_id` | uuid | 可空 | 执行 Agent；M3a 预留，M3b 起写入 |
| `input_summary` | jsonb | 非空 | 输入**摘要**，约定不放正文全文 |
| `base_version` | integer | CHECK ≥ 0 | 基准章节版本 |
| `status` | varchar(16) | CHECK，见 §2.4 | 任务状态 |
| `event_seq` | integer | 默认 0 | 已推送的最大事件序号 |
| `result_revision_set_id` | uuid | FK `revision_sets(id)` SET NULL | 成功后的结果修订集 |
| `channel` | varchar(16) | 可空（F11 起） | 执行通道，创建时落库、执行期只读 |
| `error` | jsonb | 可空 | 结构化失败原因 |
| `attempts` | integer | 默认 0 | 已尝试次数 |
| `created_by` | uuid | FK `authors(id)` CASCADE | 发起作者 |
| `created_at` | timestamptz | 默认 now() | 创建时间 |
| `updated_at` | timestamptz | 默认 now() | 最后变更 |

> 15 列基础 + `scope` + `channel`。**没有 `kind` / `task_type` 列**——任务类型由 `tool` 表达，别再新增同义列。

### 2.2 索引

| 索引 | 定义 | 用途 |
| --- | --- | --- |
| `idx_ai_tasks_work` | `(work_id, created_at DESC)` | 按作品列任务 |
| `idx_ai_tasks_status` | `(status, updated_at)` | 状态扫描、超时清理 |
| `idx_ai_tasks_scope_status` | `(scope, status)` | 按作用域统计与调度 |

### 2.3 `scope` 取值

| 值 | 引入 | 语义 |
| --- | --- | --- |
| `chapter` | M3a | 章节级 AI 创作（续写等），默认值 |
| `plot` | M3c-1 | 剧情推衍与自动建树，`chapter_id` 为空 |
| `character` | M3c-2 | 角色/关系抽取与头像生成 |
| `role_profile` | F11 | 多平台 Agent 协同的角色字段生成 |
| `editor` | M-Ed（规划中） | 选区级改写，`chapter_id` 必填 |

### 2.4 `status` 取值与迁移

```text
queued → running → succeeded
                 ↘ failed（可重试）
                 ↘ cancelled（用户取消）
```

- 进程重启时，遗留 `running` 一律置 `failed`，**不假装完成**。
- `succeeded` 且 `result_revision_set_id` 非空时，同一幂等键的重复请求直接返回既有结果。

---

## 三、`ai_task_events`（任务事件）

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | uuid | PK | 事件标识 |
| `task_id` | uuid | FK `ai_tasks(id)` CASCADE | 所属任务 |
| `event_seq` | integer | 非空 | 单调递增，SSE 补取依据 |
| `type` | varchar(24) | CHECK，见下 | 事件类型 |
| `payload` | jsonb | 非空 | 阶段/进度/结果摘要/错误/候选内容 |
| `created_at` | timestamptz | 默认 now() | 事件时间 |

- `UNIQUE (task_id, event_seq)`；索引 `idx_ai_task_events_task (task_id, event_seq ASC)`。
- `type` 现行取值：`queued` / `running` / `progress` / `succeeded` / `failed` / `cancelled`；M-Ed 规划新增 `candidate`。
- SSE 断线重连按 `Last-Event-ID` 或 `?after_seq=` 重放，再转实时订阅。

---

## 四、`revision_sets`（修订集）

| 列 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| `id` | uuid | PK | 修订集标识 |
| `chapter_id` | uuid | FK `chapters(id)` CASCADE | 所属章节 |
| `base_version` | integer | CHECK ≥ 0 | 生成时的章节版本 |
| `actor_type` | varchar | CHECK：`author`/`ai`/`import`/`rollback` | 来源类型 |
| `actor_id` | uuid | 可空 | 作者 / Agent / 来源任务标识 |
| `operations` | jsonb | 非空 | **有序操作数组**（insert / replace / 格式） |
| `status` | varchar | CHECK：`pending`/`partially_resolved`/`resolved` | 接受进度 |
| `ai_set` | boolean | 默认 false | 是否 AI 来源；AI 集不与手工合并 |
| `created_at` | timestamptz | 默认 now() | 创建时间 |

> **没有 `revision_ops` 表**。操作是 `operations` 数组里的元素，示例：`[{"type":"replace","from":10,"to":42,"text":"…"}]`。
> AI 结果必须独立成集（`actor_type='ai'`、`ai_set=true`），禁止与作者手工修订混组。

### 4.1 接受语义

`resolveOperation(ai_set && accept)` 负责：应用 `operations` → 章节 `version + 1` → 重算 `content_hash` → 自动快照。
手工修订（`ai_set=false`）接受时**只标记状态、不写正文**——这是既定语义，不是缺陷（见 BUG-2026-117-01）。

---

## 五、被引用的相邻字段（只列必要项）

| 表 | 字段 | 用途 |
| --- | --- | --- |
| `chapters` | `version`、`content_hash`、`document` | 乐观锁、正文哈希、ProseMirror 唯一正文 |
| `works` | `author_id` | 归属校验（越权一律 404） |
| `authors` | `id` | 任务与修订集的发起者 |

---

## 六、迁移叠加顺序

| 迁移 | 里程碑 | 变更 |
| --- | --- | --- |
| `1760100000000-ai-task-base.ts` | M3a | 建 `ai_tasks` + `ai_task_events` |
| `1760300001000-ai-task-plot-scope.ts` | M3c-1 | `chapter_id` 可空；新增 `scope`（默认 `chapter`）+ `(scope,status)` 索引 |
| `1760500001000-ai-task-character-scope.ts` | M3c-2 | `scope` CHECK 加入 `character` |
| `1760700000000-collab-base.ts` | F11 | 新增 `channel` 列 |
| `1760700001000-ai-task-role-profile-scope.ts` | F11 | `scope` CHECK 加入 `role_profile` |
| 待编号 | M-Ed | `scope` 加 `editor`；事件 `type` 加 `candidate`；`ai_task_events` 加 `candidate_id` |

---

## 七、扩展约定（新增 scope / 事件类型时必须遵守）

| # | 约定 | 违反后果 |
| --- | --- | --- |
| 1 | 改 `scope` CHECK 时，枚举必须**列全现值**（`chapter/plot/character/role_profile` + 新增值） | 漏一个就把既有任务写坏（M-Ed 初版漏 `role_profile`） |
| 2 | 约束名不写死：用 DO 块查 `pg_constraint`（`pg_get_constraintdef ILIKE '%scope%'`）后动态 drop | 迁移在真实库上直接失败 |
| 3 | 新增事件类型必须同步扩 `type` CHECK | 事件写入即违反约束（M-Ed 初版漏 `candidate`） |
| 4 | 事件携带业务主键时（如候选 id），加列 + 局部唯一索引，不复用 `event_seq` | 重复推送产生重复业务行 |
| 5 | 回滚先删该新增类型的行，再恢复 CHECK | 恢复约束失败，回滚卡死 |
| 6 | `input_summary` 只放摘要，不放正文全文；大文本按 `chapter_id + base_version` 读权威正文 | 隐私面扩大 + 与 M3c-2 约定冲突 |
| 7 | 任务类型走 `tool`，不新增 `kind` | 同义列并存，统计与筛选分裂 |

---

## 八、风险与回滚

| 风险 | 应对 |
| --- | --- |
| 约束名与迁移生成名不一致 | DO 块动态查找；新建约束按仓库既有命名 |
| 多分支并行改同一 CHECK | 迁移序号取 `data-source.ts` 最大值 +1；改前 rebase 核对 |
| 回滚时残留新类型数据 | down 先删对应行，再收窄 CHECK；有 `editor` 任务时显式报错 |
| 本文与代码漂移 | 任何涉及这三张表的迁移合并后，同批更新本文 |

---

## 九、关联文件

| 文件 | 说明 |
| --- | --- |
| [M3a 技术方案](../04-功能交付档案/M3a-AI创作基座/02-技术方案.md) §2.1–§2.2 | 建表原始定义 |
| [M2 技术方案](../04-功能交付档案/M2-变更协作/02-技术方案.md) §2.1 | `revision_sets` 原始定义 |
| [M3c-1 技术方案](../04-功能交付档案/M3c-1-剧情/02-技术方案.md) §迁移 | `scope` 引入与 `chapter_id` 放开 |
| [F11 技术方案](../04-功能交付档案/F11-多平台Agent协同/02-技术方案.md) §3.3 | `channel` 与 `role_profile` |
| [M-Ed 契约与迁移清单](../04-功能交付档案/M-Ed-1-2-选区菜单与AI内联/契约与迁移清单.md) | `editor` 扩展的完整 DDL 与回滚 |

---

*本文为三张表的合并基线；新增 AI 任务类型时先读 §七 再动迁移。*
