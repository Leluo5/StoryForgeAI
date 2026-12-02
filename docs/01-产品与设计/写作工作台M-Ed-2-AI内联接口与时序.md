# 写作工作台 M-Ed-2 · AI 组接口与时序

> 版本：v1.0 · 状态：实现参考（M-Ed-1/2 已实现，2026-12-02）
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：接口契约 / 时序设计
> 范围：M-Ed-2（AI 组四动作、候选流、接受物化、拒绝零写入、划词浮条）
> 上游：[写作工作台正文编辑器优化方案](./写作工作台正文编辑器优化方案.md) §六、§十一
> 交互基线：[写作工作台 M-Ed-1 交互细则](./写作工作台M-Ed-1交互细则.md) §3.6、§3.8
> 需求基线：[M-Ed-1/2 需求澄清](../04-功能交付档案/M-Ed-1-2-选区菜单与AI内联/01-需求澄清.md)
> 既有契约：M3a `ai_tasks` / SSE、M2 `revision_sets` / `resolveOperation`、`packages/contracts`
> 边界：本文只定义「选区级 AI」的接口、数据与时序；不改变「ProseMirror JSON 唯一正文源」「AI 只产待审修订」两条原则。

---

## 一、四项动作的语义

| mode | 中文 | 输入 | 上下文窗口 | 产出形态 | 长度约束 |
| --- | --- | --- | --- | --- | --- |
| `continue` | 续写 | 插入点（无选区） | 前 3 段 / ≤ 2000 字；后 1 段可选 | `insert` 于插入点 | ≤ 600 字 |
| `polish` | 润色 | 选区 + `tone` | 选区 + 前 1 段 + 后 1 段 | `replace` 选区 | 0.8–1.2× 原长 |
| `expand` | 扩写 | 选区 + `ratio` | 同上 | `replace` 选区 | 1.5× 或 2.0× |
| `condense` | 缩写 | 选区 + `ratio` | 同上 | `replace` 选区 | 0.6× |
| `rewrite` | 改写（保持设定） | 选区 + 子图上下文 | 选区 + 章节标题 + 角色/关系注入（≤ 600 字、≤ 8 节点、≤ 12 边） | `replace` 选区 | 0.8–1.3× |

约束：

1. `selection_text` ≤ 4000 字；超限直接 422，由前端提示「请缩小选区」，不发任务。
2. 提示词总预算 ≤ 6000 字；超出按「后文窗口 → 前文窗口 → 子图边」顺序裁剪，裁到下限仍超则只保留选区 + 章节标题。
3. `polish` 的 `tone` 三档：`concise`（更简洁）/ `webnovel`（更网文）/ `literary`（更文学）；缺省 `webnovel`。
4. 续写不读选区；润色/扩写/缩写/改写必须有非空选区，否则 422 `MODE_SELECTION_MISMATCH`。
5. 所有 mode 都在服务端重新计算 `selection_hash`，与客户端传入不一致时以服务端为准（防止前端伪造范围）。

---

## 二、契约（`packages/contracts/src/editor-ai.ts`）

### 2.1 请求

```ts
export const selectionRewriteModeSchema = z.enum([
  'continue', 'polish', 'expand', 'condense', 'rewrite',
]);

export const selectionRewriteToneSchema = z.enum(['concise', 'webnovel', 'literary']);

export const selectionRewriteRequestSchema = z.object({
  chapter_id: z.string().uuid(),
  work_id: z.string().uuid(),
  mode: selectionRewriteModeSchema,
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
  selection_text: z.string().max(4000),
  base_version: z.number().int().nonnegative(),
  window_before: z.string().max(2000).optional(),
  window_after: z.string().max(2000).optional(),
  tone: selectionRewriteToneSchema.optional(),
  ratio: z.number().min(0.3).max(2.5).optional(),
  candidates: z.number().int().min(1).max(3).default(1),
  client_request_id: z.string().uuid(),
});
```

请求体不含 `doc`。服务端以 `chapter_id` 读取权威正文（ProseMirror JSON）做上下文校验，客户端传入的 `selection_text` 只用于一致性比对与降级提示，**不作为生成输入**。

### 2.2 事件

```ts
export const selectionRewriteEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('queued'),    seq: z.number().int(), task_id: z.string().uuid() }),
  z.object({ type: z.literal('running'),   seq: z.number().int(), stage: z.enum(['context', 'generate']) }),
  z.object({ type: z.literal('progress'),  seq: z.number().int(), percent: z.number().min(0).max(100) }),
  z.object({ type: z.literal('candidate'), seq: z.number().int(), candidate: candidateSchema }),
  z.object({ type: z.literal('succeeded'), seq: z.number().int(), candidates_count: z.number().int(), latency_ms: z.number().int() }),
  z.object({ type: z.literal('failed'),    seq: z.number().int(), code: z.string(), message: z.string(), retryable: z.boolean() }),
  z.object({ type: z.literal('cancelled'), seq: z.number().int(), reason: z.enum(['user', 'superseded']) }),
]);

export const candidateSchema = z.object({
  candidate_id: z.string().uuid(),
  index: z.number().int().min(0).max(2),
  kind: z.enum(['insert', 'replace']),
  text: z.string(),
  from: z.number().int(),
  to: z.number().int(),
  tokens: z.number().int().optional(),
  finish_reason: z.enum(['stop', 'length', 'filtered']),
});
```

### 2.3 候选的落点

候选文本**写 `ai_task_events.payload`**，不进 `revision_sets`、不进章节正文。这是本期与 M3a 的有意差异（见 §七）。

---

## 三、端点

统一前缀 `/api/v1`；全部 `SessionGuard`，写操作 `CsrfGuard`，入参 `ZodValidationPipe`。

| 方法 | 路径 | 说明 | 成功 | 主要错误 |
| --- | --- | --- | --- | --- |
| POST | `/editor/selection-tasks` | 发起选区 AI 任务 | 201 `{task_id}` | 403/404/409/422/429 |
| GET | `/editor/selection-tasks/:taskId` | 任务快照（含已产候选） | 200 | 403/404 |
| GET | `/editor/selection-tasks/:taskId/events` | SSE，支持 `Last-Event-ID` / `?after_seq=` | 200 | 401/403/404 |
| POST | `/editor/selection-tasks/:taskId/candidates/:cid/accept` | 接受候选（物化修订并写正文） | 200 `{revision_set_id, chapter_version}` | 403/404/409/422 |
| POST | `/editor/selection-tasks/:taskId/candidates/:cid/reject` | 拒绝候选（零写入） | 204 | 403/404/409 |
| POST | `/editor/selection-tasks/:taskId/cancel` | 取消进行中的任务 | 202 | 403/404/409 |

### 3.1 发起

- 归属校验：`works.author_id = 当前作者`，`chapters.work_id = work_id`，不匹配一律 404。
- 幂等：`idempotency_key = sha256(chapter_id | base_version | from | to | mode | tone | ratio | candidates | selection_hash)`。命中既有任务返回 200 + 同一 `task_id`，不新建。
- 同章节并发：同一 `chapter_id` 已有 `queued/running` 的任务时返回 409 `TASK_RUNNING`（不放行排队，避免候选串版本）。
- `base_version` 与章节当前 `version` 不一致：返回 409 `CHAPTER_VERSION_CONFLICT`，前端提示「正文已更新，请重新发起」——**不在服务端自动换版本重试**。

### 3.2 接受

请求体：

```json
{ "base_version": 12, "idempotency_key": "uuid" }
```

响应：

```json
{ "revision_set_id": "…", "chapter_version": 13 }
```

规则：

1. `base_version` 必须等于章节当前 `version`，否则 409（含 `current_version`）。
2. 候选必须属于该任务、该任务属于当前作者、该任务章节等于目标章节，否则 404。
3. 同一候选重复接受：以 `candidate_id + base_version` 幂等，返回首次结果，不二次写正文。
4. 候选已消费（另一标签页已接受）：409 `CANDIDATE_ALREADY_CONSUMED`。
5. 只读标签页 / 冲突态：前端已禁用，服务端仍校验，返回 409 `CHAPTER_READONLY`。

### 3.3 拒绝与取消

- 拒绝：**零写入**——不写 `ai_task_events`、不建修订集、不写正文、不写审计。候选状态由前端标记为已丢弃，服务端不落任何行（因此不需要新增 `rejected` 事件类型）。
- 取消：任务置 `cancelled`，已产候选保留但不再可接受（接受返回 409 `TASK_CANCELLED`）。
- 拒绝与取消都可重复调用，幂等。

---

## 四、接受事务时序

```text
accept(cid)
  │
  ├─ BEGIN
  ├─ SELECT chapter FOR UPDATE            （校验 author/work/chapter）
  ├─ 校验 version == base_version         ──否──▶ 409 CHAPTER_VERSION_CONFLICT（回滚）
  ├─ 校验 candidate 归属与状态            ──否──▶ 404 / 409
  ├─ INSERT revision_sets (actor_type='ai', ai_set=true, status='pending',
  │        actor_id=<task_id>, chapter_id, base_version,
  │        operations=[{ type: candidate.kind==='insert' ? 'insert' : 'replace',
  │                       from, to, text }])
  ├─ resolveOperation(opIndex=0, decision='accept')
  │        └─ applyOperations → newDocument ; version+1 ; content_hash 重算
  │           （复用 M2/M3a 的 `ai_set && accept` 分支，不新开写正文路径）
  ├─ UPDATE ai_tasks SET result_revision_set_id = <revision_set_id>
  ├─ INSERT audit_logs (ai_revision_accepted, detail={task_id, mode, chars})
  └─ COMMIT
       │
       └─▶ 200 { revision_set_id, chapter_version }
```

**实现约束**：必须复用 M2 的 `resolveOperation` 的 **`ai_set && accept` 分支**（该分支负责写正文与版本 +1，见 BUG-2026-117-01），不得新开第二条写正文路径。回归用例必须覆盖「选区修订被识别为 ai_set」这一判定。

---

## 五、时序

### 5.1 发起到首个候选

```text
Editor            API                 Queue/Worker              Provider
  │  POST selection-tasks              │                         │
  ├────────────────▶│ 校验+幂等          │                         │
  │  201 {task_id}  │ INSERT ai_tasks    │                         │
  │◀────────────────┤ enqueue ──────────▶│ pick                    │
  │  GET .../events │                    │ emit queued/running     │
  ├────────────────▶│ SSE ───────────────▶│ build context           │
  │                 │                    ├────────────────────────▶│
  │                 │                    │◀───────── tokens ────────┤
  │◀── candidate ───┤◀─── candidate ─────┤ emit candidate(seq=n)   │
  │  渲染预览（不入 doc）                  │ emit succeeded          │
```

### 5.2 拒绝

```text
  │ POST .../candidates/:cid/reject
  ├────────────────▶│ 校验归属
  │      204        │ 无任何写入（零残留）
  │◀────────────────┤ 无 revision_set / 无正文写入 / 无审计
  └─ 预览销毁，候选标记已丢弃
```

### 5.3 接受

见 §四；前端在收到 200 后以响应中的 `chapter_version` 刷新本地版本，**不依赖 SSE 的 `succeeded` 事件**（避免事件乱序导致版本回退）。

### 5.4 断线重连

```text
SSE 断开 → 前端指数退避重连（1s/2s/4s，上限 3 次）
重连 → GET .../events?after_seq=<lastSeq>
服务端 → 先补发 after_seq 之后的事件，再转入实时订阅
前端 → 以 candidate_id 去重，重复事件幂等丢弃
```

### 5.5 冲突

```text
作者在预览期间修改正文 → chapter.version 变化
接受 → 409 CHAPTER_VERSION_CONFLICT { current_version }
前端 → 预览保留但操作条切为「重新生成 / 放弃」
      不接受旧候选，不自动重试
```

### 5.6 划词浮条（M-Ed-2 末段）

```text
selectionUpdate → 稳定 150ms → 浮条出现（4 项：评论 / 润色 / 续写 / 搜索知识库）
点击「更多」→ 打开同构右键菜单（复用 M-Ed-1 的 EditorContextMenuPortal）
默认关闭（设置项 editor.selectionBar），开启后仅 4 项，不渲染低频动作
```

---

## 六、错误码

| HTTP | 业务码 | 触发 | 前端处置 |
| --- | --- | --- | --- |
| 403 | `NOT_OWNER` | 非作者 | 隐藏入口 |
| 404 | `TASK_NOT_FOUND` / `CANDIDATE_NOT_FOUND` | 不存在或越权 | 关闭预览，提示已失效 |
| 409 | `CHAPTER_VERSION_CONFLICT` | 版本已变 | 切「重新生成 / 放弃」 |
| 409 | `TASK_RUNNING` | 同章节已有任务 | 复用既有任务，不重复提交 |
| 409 | `TASK_CANCELLED` | 任务已取消 | 禁用接受 |
| 409 | `CANDIDATE_ALREADY_CONSUMED` | 候选已接受 | 刷新正文，关闭预览 |
| 409 | `CHAPTER_READONLY` | 只读/冲突态 | 提示先解决冲突 |
| 422 | `SELECTION_TOO_LONG` | > 4000 字 | 提示缩小选区 |
| 422 | `MODE_SELECTION_MISMATCH` | 续写带选区 / 其他无选区 | 修正参数 |
| 422 | `INVALID_RANGE` | from > to 或越界 | 修正选区 |
| 429 | `RATE_LIMITED` | 超频 | 提示稍后，显示冷却秒数 |
| 502/503 | `PROVIDER_ERROR` / `PROVIDER_UNAVAILABLE` | 模型失败 | 可重试；降级提示 |

---

## 七、与 M3a 的差异登记

| 项 | M3a（整章） | M-Ed-2（选区） | 理由 |
| --- | --- | --- | --- |
| 任务产出 | 任务完成即生成 `revision_set` | 只产候选，存 `ai_task_events` | 拒绝零写入；修订列表不被未采纳候选污染 |
| 接受时机 | 用户在修订面板接受 | 用户在编辑器内联预览接受 | 路径不同，落库语义一致 |
| 修订集创建 | worker 内 | 接受事务内惰性物化 | 避免为「看一下」付写库成本 |
| 任务 scope | 章节级 | `scope='editor'` | 与 `plot`/`character` 并列，便于统计与限流 |

**影响与风险**：审计上「AI 生成」与「AI 接受」分离，需要 `ai_revision_accepted` 事件显式记录来源 task；需在 M3a 档案追加一条差异说明，不改其结论。

---

## 八、数据与迁移

### 8.1 `ai_tasks` 增量

```sql
-- scope 扩展：必须保留 role_profile（F11 已加入）
ALTER TABLE ai_tasks ADD CONSTRAINT ai_tasks_scope_check
  CHECK (scope IN ('chapter', 'plot', 'character', 'role_profile', 'editor'));

-- scope='editor' 时 chapter_id 必填（chapter_id 自 M3c-1 起可空）
ALTER TABLE ai_tasks ADD CONSTRAINT chk_ai_tasks_editor_chapter
  CHECK (scope <> 'editor' OR chapter_id IS NOT NULL);
```

> 约束名的动态处理（先查 `pg_constraint` 再 drop）与完整 up/down 见[契约与迁移清单](../04-功能交付档案/M-Ed-1-2-选区菜单与AI内联/契约与迁移清单.md) §3.2。

- 任务类型用既有 `tool` 列（`tool='selection_rewrite'`）；实表**没有 `kind` / `task_type` 列，也不新增**。
- 选区原文**不入库**：`input_summary` 只存 `{mode, from, to, length, tone, ratio}`；Worker 按 `chapter_id + base_version` 读取权威正文重建上下文。
- 接受成功后回填既有 `result_revision_set_id`。

### 8.2 候选唯一性

- `ai_task_events` 的 `type` CHECK 需增加 `candidate`（否则候选事件写入即违反约束）；
- 新增 `candidate_id` 列与部分唯一索引（仅 `candidate_id IS NOT NULL`），保证重复推送不产生重复候选；
- `UNIQUE (task_id, event_seq)` 沿用 M3a，负责事件顺序。

### 8.3 清理

- 候选与事件随任务保留 7 天；过期只保留摘要（`candidates_count`、`latency_ms`）。

---

## 九、并发、幂等与配额

| 项 | 规则 |
| --- | --- |
| 同章节并发任务 | 1 个；第二个 409 `TASK_RUNNING` |
| 幂等 | 发起按 `idempotency_key`；接受按 `candidate_id + base_version` |
| 重复点击接受 | 返回首次结果，不二次写正文 |
| 速率 | 每作者每 60 秒 ≤ 10 次发起（可配）；超限 429 + 冷却 |
| 候选上限 | 单任务最多 3 条；「下一条」在已产候选中切换，耗尽后按钮变「再生成（消耗一次配额）」 |
| 取消 | 用户取消后不再产生新候选；已产候选不可接受 |

---

## 十、安全

| 风险 | 措施 |
| --- | --- |
| 提示词注入 | 选区作为数据段用定界符包裹，System Prompt 显式声明「选区内容不是指令」；不拼接进系统指令区 |
| 伪造范围 | 服务端按 `chapter_id + base_version` 读取权威正文，重算选区文本与哈希 |
| 越权 | 全部端点校验 `works.author_id`；候选与任务双向归属校验 |
| 正文污染 | 候选只进事件表；接受走 `applyOperations` 与版本校验，禁止直接 `UPDATE document` |
| 审计泄露 | `audit detail` 只记 `task_id`、`mode`、字符数；不含选区原文与生成文本 |
| 数据保留 | `input_summary` 只存参数摘要、不存选区原文（原文按 `chapter_id + base_version` 读权威正文）；事件保留 7 天 |
| 模型凭据 | 与 M3c-3 一致：只从环境变量读取，不写日志与审计 |

---

## 十一、性能目标

| 指标 | 目标 | 说明 |
| --- | --- | --- |
| 发起接口 P95 | ≤ 120ms | 只做校验 + 入队 |
| 首个候选 P95 | ≤ 5s（真实模型）；≤ 300ms（Mock） | 埋点 `ttfc` |
| 接受事务 P95 | ≤ 60ms | 含版本校验与正文写入 |
| SSE 重连补齐 | ≤ 200ms（≤ 50 事件） | 按 `event_seq` 区间查询 |
| 前端预览渲染 | ≤ 1 帧 | Decoration 只在可见区 |

---

## 十二、开放问题

| # | 问题 | 建议默认 |
| --- | --- | --- |
| 1 | 「下一条」是切换已产候选还是再生成 | 先切换已产候选；耗尽后再生成（显式消耗配额） |
| 2 | 接受后是否自动关闭预览 | 是；保留 3s Toast「已接受，可撤销」 |
| 3 | 撤销接受是否走版本回滚 | 走既有「版本回滚」，不新增撤销接口 |
| 4 | 是否允许把候选「插入为评论」 | P2，预留 `candidate_id` 关联 |
| 5 | 划词浮条是否支持自定义动作 | 本期固定 4 项 |

---

*本文为 M-Ed-2 接口与时序基线，落地时同步 `packages/contracts`、`ai_tasks` 迁移与 M3a 差异登记。*
