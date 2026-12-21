# 写作工作台正文编辑器 M-Ed-2 状态机 CAS 实现

> 版本：v1.0 · 状态：设计稿（2026-12-16）  
> 项目：StoryForgeAI —— 专业小说 AI 写作软件  
> 类型：实现设计（状态机 / 条件更新 / 锁顺序）  
> 关联：  
> - [写作工作台正文编辑器M-Ed-2并发控制策略](./写作工作台正文编辑器M-Ed-2并发控制策略.md)  
> - [写作工作台正文编辑器M-Ed-2竞态处理](./写作工作台正文编辑器M-Ed-2竞态处理.md)  
> - [写作工作台正文编辑器M-Ed-2详细设计](./写作工作台正文编辑器M-Ed-2详细设计.md)  
> - M3a AI 创作基座技术方案（`ai_tasks.status`、事件序）  
> 权威口径：用 **CAS（Compare-And-Swap）式条件更新** 实现任务状态与结果消费的互斥转移；不以「先读后写」应用层判断作为唯一安全边界。客户端 session 使用 **epoch 守卫**（软 CAS）。数据库以 PostgreSQL + 行锁 / `UPDATE … WHERE status = …` 为准。

---

## 〇、CAS 在本系统的含义

分布式里经典 CAS 是 CPU 原语；在本服务中落地为：

```text
UPDATE row
   SET field = $new, … 
 WHERE id = $id AND field = $expected
返回 affected_rows
  = 1 → 本方赢得转移
  = 0 → 他方已改；读最新行裁决（幂等成功 / 409 / 忽略）
```

**两条独立 CAS 轴**（不要混成一个字段）：

| 轴 | 字段 | 作用 |
|----|------|------|
| **生命周期** | `status` | queued → running → succeeded\|failed\|cancelled |
| **消费** | `consumed_at` + `consume_action` | null → 已消费（accept / dismiss / reject_via_panel） |

消费轴仅在 `status = succeeded` 后有意义（不变量 I3）。

---

## 一、任务生命周期状态机

### 1.1 合法转移

```text
                    ┌──────────────┐
         create     │    queued    │
        ──────────► │              │
                    └──────┬───────┘
                           │ claim (worker)
                           ▼
                    ┌──────────────┐
              ┌─────│   running    │─────┐
              │     └──────────────┘     │
         cancel │         │ succeed      │ fail
              │         ▼              │
              │  ┌─────────────┐       │
              │  │  succeeded  │       │
              │  └─────────────┘       │
              │         │              │
              ▼         │              ▼
       ┌───────────┐    │       ┌──────────┐
       │ cancelled │    │       │  failed  │
       └───────────┘    │       └────┬─────┘
                        │            │ retry（新任务或复位，见 §1.3）
                        ▼            ▼
                     （终态）      queued（仅显式 retry API）
```

| from \ to | queued | running | succeeded | failed | cancelled |
|-----------|--------|---------|-----------|--------|-----------|
| （新建） | ✓ | | | | |
| queued | | ✓ | | | ✓ |
| running | | | ✓ | ✓ | ✓ |
| succeeded | | | | | |
| failed | ✓* | | | | |
| cancelled | ✓* | | | | |

\*仅通过 **retry API** 显式复位，且须新 `idempotency_key` 或产品规定的 retry 键策略（与 M3a 对齐：失败/取消可 retry）。

**禁止**：`succeeded → cancelled`、`succeeded → failed`、`cancelled → succeeded`、`failed → succeeded`（不经 retry）。

### 1.2 转移的 CAS SQL 模板

**queued → running（Worker claim）**

```sql
UPDATE ai_tasks
SET status = 'running',
    updated_at = now()
WHERE id = $taskId
  AND status = 'queued'
RETURNING *;
```

`RETURNING` 为空 → 任务已被 cancel 或其它 worker claim；当前 job **停做**（ack 掉，避免双跑模型）。

**running → succeeded**

```sql
UPDATE ai_tasks
SET status = 'succeeded',
    -- M-Ed-2：candidates / payload 字段按表结构
    result_payload = $payload::jsonb,
    result_revision_set_id = $revisionSetId,  -- 可空
    updated_at = now()
WHERE id = $taskId
  AND status = 'running'
RETURNING *;
```

为空 → 已被 cancel：丢弃模型结果（不写 succeeded）；可选写审计 `ai_task_result_dropped_after_cancel`。

**running → failed**

```sql
UPDATE ai_tasks
SET status = 'failed',
    error = $error,
    updated_at = now()
WHERE id = $taskId
  AND status = 'running'
RETURNING *;
```

**queued|running → cancelled**

```sql
UPDATE ai_tasks
SET status = 'cancelled',
    updated_at = now()
WHERE id = $taskId
  AND status IN ('queued', 'running')
RETURNING *;
```

- 已是 `cancelled`：幂等返回 200 + 当前行。  
- 已是 `succeeded|failed`：422 或 409，body 带 `current_status`。

### 1.3 Retry

M3a：失败/取消可重试。两种实现择一写死：

| 策略 | 做法 | CAS |
|------|------|-----|
| **新任务行（推荐）** | 新 UUID + 新 idempotency_key | 无旧行回写竞争 |
| 行内复位 | `failed\|cancelled → queued` | `WHERE status IN ('failed','cancelled')` 清 error 再入队 |

Inline 场景推荐 **新任务行**，避免与「已 succeeded 未消费」语义纠缠。

---

## 二、消费轴 CAS（M-Ed-2 核心）

### 2.1 字段

```text
consumed_at      timestamptz NULL
consume_action   varchar NULL  CHECK IN ('accept','dismiss','reject_via_panel')
consumed_by      uuid NULL
```

### 2.2 消费 CAS

```sql
UPDATE ai_tasks
SET consumed_at = now(),
    consume_action = $action,
    consumed_by = $userId,
    updated_at = now()
WHERE id = $taskId
  AND status = 'succeeded'
  AND consumed_at IS NULL
RETURNING *;
```

| affected | 含义 |
|----------|------|
| 1 | 本请求赢得消费权；继续做 accept 写正文或 dismiss 收尾 |
| 0 | 读行：若已是同 action → 幂等回放；若不同 action → 409 ALREADY_CONSUMED |

### 2.3 Accept 与写正文的事务边界

**必须在同一 DB 事务内**：

```text
BEGIN
  -- 锁顺序全局固定：先 chapter 后 task（全代码一致）
  SELECT * FROM chapters WHERE id = $chapterId FOR UPDATE;
  SELECT * FROM ai_tasks WHERE id = $taskId FOR UPDATE;

  -- 再 CAS 消费（或等价：检查 consumed_at IS NULL 后赋值）
  -- 校验 expected_text / mapped 区间
  -- 应用正文 + version++ + revision 审计
  -- 设置 consumed_at = accept
COMMIT
```

在已持有 `FOR UPDATE` 时，CAS 的 `WHERE consumed_at IS NULL` 仍建议保留（防御漏锁路径）。

**仅 dismiss**：

```text
BEGIN
  SELECT * FROM ai_tasks WHERE id = $taskId FOR UPDATE;
  CAS consume action=dismiss
COMMIT
```

不必锁 chapter（不改正文）。

### 2.4 幂等回放（推荐）

```ts
async function inlineAccept(...) {
  const row = await casConsume(taskId, 'accept', userId);
  if (!row) {
    const cur = await getTask(taskId);
    if (cur.consume_action === 'accept') {
      return replayAcceptResponse(cur); // 200 + server_version 摘要
    }
    throw conflict('ALREADY_CONSUMED', cur.consume_action);
  }
  try {
    return await applyToChapter(...);
  } catch (e) {
    // 可选：补偿将 consumed 回滚极危险，不推荐
    // 推荐：apply 前完成所有校验；apply 失败则标记任务需人工（罕见）
    throw e;
  }
}
```

**原则**：先校验（文本、租约、version）再 CAS 消费，或 CAS 后 apply 的失败率须极低；避免「已 consumed 但正文未改」的分裂态。更稳顺序：

```text
FOR UPDATE chapter + task
→ 校验租约、status、文本
→ 应用正文
→ 写 consumed_at
COMMIT
```

此时 CAS 与锁合并为「事务内读到 unconsumed 才继续」；并发第二事务阻塞在锁上，提交后读到已消费再 409/回放。

正文保存路径的**乐观锁 version CAS、冲突变基重试、与 accept 悲观锁分工、全局锁顺序与死锁**见 [乐观锁与并发锁策略](./写作工作台乐观锁与并发锁策略.md)。

---

## 三、事件序 `event_seq` 与 CAS

每次状态变化追加事件，避免「状态更新成功、事件丢失」与乱序覆盖：

```sql
-- 伪代码：同一事务
UPDATE ai_tasks SET status = $new, event_seq = event_seq + 1, ...
 WHERE id = $id AND status = $expected
RETURNING event_seq;

INSERT INTO ai_task_events (task_id, event_seq, type, payload)
VALUES ($id, $newSeq, $type, $payload);
```

SSE 订阅者按 `event_seq` 去重；snapshot 带当前 `status, event_seq, consumed_at`。

---

## 四、S1 同章 inflight 与 CAS

创建 inline 任务前（同事务）：

```sql
SELECT id FROM ai_tasks
WHERE chapter_id = $chapterId
  AND kind LIKE 'inline_%'
  AND status IN ('queued', 'running')
FOR UPDATE;  -- 可选：锁章节下任务集，或依赖应用层+唯一部分索引

-- 若存在 → 409 CHAPTER_INLINE_IN_FLIGHT
INSERT INTO ai_tasks (..., status) VALUES (..., 'queued');
```

PostgreSQL **部分唯一索引**（更强）：

```sql
CREATE UNIQUE INDEX uq_ai_tasks_chapter_inline_inflight
ON ai_tasks (chapter_id)
WHERE status IN ('queued', 'running')
  AND kind LIKE 'inline_%';
```

注意：部分唯一索引在「同时只能有一行匹配」时生效；若业务允许非 inline 并行，索引条件必须含 `kind` 前缀。若 PG 版本/语义对多 kind 不友好，可用 **章节侧 `inline_inflight_task_id`** 字段 CAS：

```sql
UPDATE chapters
SET inline_inflight_task_id = $newTaskId
WHERE id = $chapterId
  AND inline_inflight_task_id IS NULL;
```

任务终态时清空（succeeded/failed/cancelled 的 CAS 成功分支内）。

---

## 五、客户端 Session「软 CAS」

浏览器无共享内存 CAS，用 **单调 epoch** 模拟：

```ts
class InlineAISessionController {
  private epoch = 0;
  private session: Session | null = null;

  /** 类似 compare: expectedEpoch, swap: new state */
  private commit(expectedEpoch: number, next: Session | null): boolean {
    if (this.epoch !== expectedEpoch) return false;
    this.session = next;
    return true;
  }

  async onTaskSucceeded(taskId: string, boundEpoch: number, payload: Payload) {
    if (this.epoch !== boundEpoch) return; // CAS fail: 丢弃
    if (!this.session || this.session.taskId !== taskId) return;
    if (this.session.status === 'applying') return; // 不回退
    this.session = { ...this.session, status: 'ready', candidates: payload.candidates };
  }

  start() {
    const bound = ++this.epoch; // 使所有旧回调 CAS 失败
    // ...
    void this.run(bound);
  }
}
```

**硬规则**：

- 任何 async 回调入口第一句：`if (boundEpoch !== this.epoch) return`  
- `start` / `dispose` 只通过 `++epoch` 使旧链失效，不必等旧 Promise 结束  

---

## 六、完整路径上的 CAS 点清单

| 步骤 | CAS / 锁 | 失败行为 |
|------|----------|----------|
| 创建任务 | UNIQUE(idempotency_key)；S1 索引或 chapter inflight CAS | 附着或 409 |
| 入队后 Worker 启动 | status queued→running | job 结束 |
| 用户 cancel | status ∈ (queued,running)→cancelled | 422 若已终态 |
| Worker 完成 | status running→succeeded | 丢弃结果 |
| Worker 失败 | running→failed | 同上 |
| 内联 accept | 锁章+任务；consumed null→accept；version++ | 409 / 回放 |
| 内联 dismiss | consumed null→dismiss | 409 |
| 面板 reject | 消费 CAS 或 op 级状态机（M2） | 与 consumed 对齐 |
| SSE 送达 | epoch + taskId 软 CAS | 忽略 |

---

## 七、TypeScript 参考实现（服务端）

```ts
// 示意：TypeORM / 原生 SQL 均可
type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

async function transitionStatus(
  em: EntityManager,
  taskId: string,
  from: TaskStatus | TaskStatus[],
  to: TaskStatus,
  patch: Record<string, unknown> = {},
): Promise<AITask | null> {
  const fromList = Array.isArray(from) ? from : [from];
  const result = await em.query(
    `
    UPDATE ai_tasks
    SET status = $2,
        updated_at = now()
        /* + patch columns */
    WHERE id = $1
      AND status = ANY($3::text[])
    RETURNING *
    `,
    [taskId, to, fromList],
  );
  const row = result[0] ?? null;
  if (row) {
    await appendEvent(em, taskId, to, patch);
  }
  return row;
}

async function casConsume(
  em: EntityManager,
  taskId: string,
  action: 'accept' | 'dismiss' | 'reject_via_panel',
  userId: string,
): Promise<AITask | null> {
  const result = await em.query(
    `
    UPDATE ai_tasks
    SET consumed_at = now(),
        consume_action = $2,
        consumed_by = $3,
        updated_at = now()
    WHERE id = $1
      AND status = 'succeeded'
      AND consumed_at IS NULL
    RETURNING *
    `,
    [taskId, action, userId],
  );
  return result[0] ?? null;
}
```

Worker：

```ts
async function process(job: Job) {
  const claimed = await transitionStatus(em, job.data.taskId, 'queued', 'running');
  if (!claimed) return; // 已被取消或已 claim

  try {
    const payload = await generate(...);
    const done = await transitionStatus(em, job.data.taskId, 'running', 'succeeded', {
      result_payload: payload,
    });
    if (!done) {
      // 取消获胜：不落结果
      return;
    }
  } catch (e) {
    await transitionStatus(em, job.data.taskId, 'running', 'failed', {
      error: serialize(e),
    });
    throw e; // 交由 BullMQ 决定是否重试；注意重试前 status 已 failed 时 claim 不会再次 queued→running
  }
}
```

**BullMQ 重试注意**：若 `failed` 后框架再跑同 job，须在 process 开头允许 `failed → running` **仅当** attempts 未用尽且产品允许，或 **重新 queued**。更简单：失败不自动重试模型调用，由用户点重试建新任务。

---

## 八、与竞态族的对应

| 竞态 | CAS 点 |
|------|--------|
| A 双击 / 重试 | idempotency UNIQUE + starting 软闸 |
| B 旧 SSE | epoch 软 CAS |
| C 双 accept | consumed CAS / 行锁 |
| D 文本漂移 | 事务内校验，失败不 CAS 消费（或先校验后写正文再消费） |
| E 写权 | 租约校验在同一事务，失败不消费 |
| F cancel×succeed | status CAS 互斥 |

---

## 九、测试要点

| 用例 | 做法 | 期望 |
|------|------|------|
| 并行 queued→running | 两 worker 同 task | 仅一行 RUNNING 转移成功 |
| cancel vs succeed | 并发 UPDATE | 仅一终态 |
| 并行 consume | 两 accept | 仅一次 consumed；一次正文变更 |
| 软 CAS | dispose 后 fire succeeded | UI 不更新 |
| 回放 | 第二次 accept | 200 回放或 409 且正文不变 |

可用 pg 事务交叉或测试里 `SELECT pg_sleep` 插桩扩宽窗口。

---

## 十、反模式

| 反模式 | 问题 |
|--------|------|
| 先 `find` 再 `if status==queued` 再 `save` | 两请求同时通过 if |
| 无 WHERE 的 status 赋值 | 覆盖终态 |
| 先 consumed 再校验文本失败 | 分裂态 |
| 锁顺序 chapter/task 不一致 | 死锁 |
| 客户端只靠 React state 防双击 | 同步双击穿透 |
| Worker 在 CAS 前调用付费模型 | cancel 后仍计费（可用「先 claim 再调用」降低，无法完全消除） |

---

## 十一、落地检查清单

- [ ] 所有 status 变更走 `transitionStatus` / 等价 SQL  
- [ ] consume 唯一入口 `casConsume` 或锁内赋值  
- [ ] Worker claim 失败不调用模型（尽量）  
- [ ] cancel 与 succeed 互斥已测  
- [ ] 双 accept 已测  
- [ ] 客户端回调全部带 epoch  
- [ ] 锁顺序文档化并 code review  
- [ ] 接口错误码：`ALREADY_CONSUMED` / `CHAPTER_INLINE_IN_FLIGHT` / `TEXT_MISMATCH` / `STALE_BASE`

---

## 十二、文档同步

- 竞态处理文中 F 族、统一裁决表指向本文 SQL 级实现。  
- 并发策略 L3/L4 指向本文事务边界。  
- 接口契约与 M3a 任务表迁移：补 `consumed_*` 列与部分索引（若采用）。
