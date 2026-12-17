# 写作工作台正文编辑器 M-Ed-2 并发控制策略

> 版本：v1.0 · 状态：设计稿（2026-12-16）  
> 项目：StoryForgeAI —— 专业小说 AI 写作软件  
> 类型：并发 / 一致性 / 交互边界设计  
> 关联：  
> - [写作工作台正文编辑器M-Ed-2详细设计](./写作工作台正文编辑器M-Ed-2详细设计.md)  
> - [写作工作台正文编辑器验收用例](./写作工作台正文编辑器验收用例.md)  
> - [全栈 AI 小说写作工作台总设计](../superpowers/specs/2026-11-15-writing-workbench-system-design.md)（§7 多标签 · §8 冲突 · §9 AI 任务）  
> - M3a AI 创作基座技术方案（`idempotency_key`、任务状态机）  
> 权威口径：在 **AI 不直接覆盖正文**、**单章单 active 内联预览**、**接受必经版本与消费校验** 前提下，定义客户端闸门、服务端锁与幂等、多标签/跨入口竞态矩阵与失败语义。本文是 M-Ed-2 的并发专章，不重复叙述预览 UI 细节。

---

## 〇、并发问题域

内联 AI 同时触及四条时间线，任意交叉都可能造成「双写、错位接受、幽灵预览、配额浪费」：

```text
T1 作者本地输入          → WAL / base_version 前进
T2 内联任务生命周期      → queued → running → succeeded|failed|cancelled
T3 内联预览会话          → loading → ready|stale → applying → idle
T4 修订面板 / 其它标签   → 接受、拒绝、写权租约切换
```

| 维度 | 典型风险 | 控制目标 |
|------|----------|----------|
| 同页连续点 AI | 多任务、多预览叠层 | 单 active 会话 |
| 生成中打字 | 接受打到错误锚点 | 映射 + STALE_BASE |
| 双标签同章 | 两边同时 accept | 写权租约 + 服务端行锁 + consumed |
| 内联 + 修订面板 | 同结果接受两次 | ALREADY_CONSUMED 幂等 |
| 重试 / 重复提交 | 双任务双计费 | idempotency_key 唯一 |
| 网络乱序 | 旧 SSE 覆盖新预览 | taskId 世代校验 |

**非目标**：多人实时 OT/CRDT；跨作品全局 AI 队列公平调度（仅需作品级基本限流时可另案）。

---

## 一、控制原则

| # | 原则 | 含义 |
|---|------|------|
| P1 | **单写权** | 无章节写权（多标签只读、conflict、restoring）不得创建任务、不得 inline-accept |
| P2 | **单 active 预览** | 每 `(client_tab, chapter_id)` 至多一个 InlineAISession；新开必先结束旧会话 |
| P3 | **结果单次消费** | 每个成功任务的候选结果至多被 **accept 或 dismiss** 一次（`consumed_at` / `consume_action`） |
| P4 | **接受以服务端为准** | 客户端映射只是优化；最终以行锁下的 `base_version` 与 rebase/409 为准 |
| P5 | **任务与预览解耦** | 取消预览 ≠ 必须立刻杀 Worker（可 dismiss 预览、任务仍跑完供修订面板）；杀任务必须显式 cancel |
| P6 | **乱序无效** | 任何异步回调必须携带 `task_id`；与当前 session.taskId 不一致则丢弃 |
| P7 | **失败不伪装** | 409/消费冲突展示真实原因，不静默重试 accept 致重复 |

---

## 二、状态与所有权

### 2.1 服务端：AITask 扩展字段（并发相关）

在 M3a 任务表上明确（名称可调整，语义必备）：

| 字段 | 说明 |
|------|------|
| `idempotency_key` | UNIQUE；创建去重 |
| `status` | queued / running / succeeded / failed / cancelled |
| `result_revision_set_id` | 可选；accept 前可为空（档位 B） |
| `consumed_at` | 非空表示结果已消费 |
| `consume_action` | `accept` \| `dismiss` \| `reject_via_panel` |
| `consumed_by` | user_id / client_id 审计 |
| `chapter_id` | 并发查询与闸门粒度 |

**不变量**：

```text
consumed_at IS NULL  ∨  status = 'succeeded'
consume_action = 'accept' → 正文侧已产生对应 ai 修订应用（或等价历史）
同一 task_id 上 consumed 转换只成功一次
```

### 2.2 客户端：InlineAISession

```ts
type InlineAISession = {
  sessionEpoch: number;     // 单调，每次 start 自增
  taskId: string | null;
  chapterId: string;
  status: 'loading' | 'ready' | 'stale' | 'error' | 'applying';
  anchor: { from: number; to: number; originalText: string; baseVersion: number };
  candidates: Array<{ index: number; text: string }>;
  activeIndex: number;
  mapped: { from: number; to: number } | null;
};
```

`sessionEpoch` 用于：SSE/HTTP 返回时若 `epoch !== current` 则忽略（防止取消后旧响应「复活」预览）。

### 2.3 章节写权租约（既有）

沿用总设计 §7.4：

- 同浏览器同章节仅一个标签持有写权；  
- 无写权：只读浏览，**禁止** `start` / `inline-accept`；  
- 接管写权时：新持有者应 `dismiss` 或作废本页未消费预览，并与服务端 `base_version` 对齐后再开 AI。

---

## 三、分层闸门

### 3.1 L0 — UI / 命令层（同步）

| 检查 | 失败行为 |
|------|----------|
| `canWrite` | 禁用 AI 菜单；run 直接 return |
| `saveState ∈ {conflict, restoring, save_failed?}` | 禁用；save_failed 是否允许仅生成不允许接受——**建议生成可、接受不可**，避免在未知持久化上应用 |
| 已有 session 且 status∈{loading,ready,stale,applying} | 弹出确认：放弃预览 / 取消生成 |
| 选区超长 | 422 级提示，不发请求 |

### 3.2 L1 — SessionController（单页互斥）

```text
start(kind, ctx):
  if session && !session.terminal:
    confirm → disposeSession({ cancelTask: session.status==='loading' })
  epoch++
  session = { epoch, status: loading, anchor: freeze(ctx), ... }
  POST createTask(...)
  onResponse:
    if response.epoch != session.epoch: ignore
    bind taskId
  onSSE(event):
    if event.taskId != session.taskId: ignore
    apply event
```

`disposeSession`：

- 清 Decoration 与 PreviewBar；  
- `cancelTask=true` 时调用 cancel API（best-effort）；  
- 否则仅 `inline-dismiss`（若已 succeeded）或丢弃本地 loading 绑定（任务可继续，结果进修订面板可选策略见 §5.3）。

### 3.3 L2 — 服务端创建任务

```text
BEGIN
  校验章节写权 / 身份
  INSERT task ON CONFLICT (idempotency_key):
    IF existing.succeeded AND existing.consumed_at IS NULL
      → 返回已有 task（幂等重放）
    IF existing.succeeded AND consumed
      → 409 或返回已消费状态（客户端应换新 key）
    IF existing in (queued, running)
      → 409 IN_FLIGHT + task_id（客户端可附着监听而非新开）
  入队 BullMQ
COMMIT
```

**同章并行任务策略（产品选择）**：

| 策略 | 行为 | 适用 |
|------|------|------|
| **S1 严格（推荐 MVP）** | 同 `chapter_id` 仅允许 1 个 `queued\|running` 的 `inline_*` kind | 实现简单、配额可控 |
| S2 宽松 | 允许多 inline 任务并行，但客户端仍只展示一个 preview | 服务端仍可能堆积 |

MVP 采用 **S1**：创建前查询

```sql
SELECT id FROM ai_tasks
 WHERE chapter_id = $1
   AND kind LIKE 'inline_%'
   AND status IN ('queued','running')
 LIMIT 1
```

存在则 409 `CHAPTER_INLINE_IN_FLIGHT`，body 带 `task_id`，便于附着。

修订面板发起的**非 inline** 工具（整章续写等）是否与 inline 互斥：建议 **不互斥**，但 accept 共用章节行锁，由版本号解决。

### 3.4 L3 — inline-accept 临界区

```text
BEGIN  -- 章节行锁 FOR UPDATE
  lock chapter
  task = get task FOR UPDATE
  assert task.status == succeeded
  assert task.consumed_at IS NULL else 409 ALREADY_CONSUMED
  assert client 写权
  if client_base_version != chapter.version:
    try rebase operations against current doc
    if fail → 409 STALE_BASE
  apply accept (写正文 + revision 审计 + version++)
  task.consumed_at = now()
  task.consume_action = 'accept'
COMMIT
```

**关键**：`task` 行锁与 `chapter` 行锁顺序全局固定（先 chapter 后 task，或相反），全代码统一，避免死锁。

条件更新 SQL、消费轴与生命周期轴分离、`transitionStatus` / `casConsume` 参考实现见 [M-Ed-2 状态机 CAS 实现](./写作工作台正文编辑器M-Ed-2状态机CAS实现.md)。保存路径乐观锁冲突重试与全局锁顺序见 [乐观锁与并发锁策略](./写作工作台乐观锁与并发锁策略.md)。

### 3.5 L4 — dismiss / 面板 reject

- `inline-dismiss`：`consumed_at` + `dismiss`；不改正文。  
- 修订面板 reject 全部 op：若 task 尚未 consumed，同时标记 `consume_action=reject_via_panel`。  
- 已 accept 的 task 上 dismiss → 409 ALREADY_CONSUMED。

---

## 四、竞态矩阵（核心）

> 时序、检测谓词、裁决算法与不变量 I1–I6 见专文 [M-Ed-2 竞态处理](./写作工作台正文编辑器M-Ed-2竞态处理.md)。

| # | 场景 | 期望 |
|---|------|------|
| R1 | 双击「润色」 | 第二次被 L0/L1 挡住或同 key 幂等返回同一 task |
| R2 | loading 时再开「续写」 | 确认后 cancel/dismiss 旧会话再 start |
| R3 | ready 时 accept 连点 | L1 `applying` 闸 + 服务端 consumed；第二次 409 |
| R4 | 内联 accept 同时面板 accept 同结果 | 一方成功，另一方 ALREADY_CONSUMED |
| R5 | 生成中作者插入文字于选区前 | Mapping 更新 mapped；必要时 stale |
| R6 | 生成中删除原选区文本 | stale；accept → 409 或明确失败 |
| R7 | 任务成功 SSE 晚到，用户已 dispose | epoch/taskId 不匹配，忽略；任务未消费可留面板 |
| R8 | 标签 A 写权，标签 B 只读点 AI | B 禁用；A 正常 |
| R9 | B 接管写权时 A 仍有 ready 预览 | A 变只读后禁止 accept；A 应收听写权丢失事件并冻结会话 |
| R10 | 同 idempotency_key 网络重试 | UNIQUE 命中，返回原 task，不二次入队 |
| R11 | S1 下另一客户端已有 running inline | 409 IN_FLIGHT；可展示「章节正有生成进行中」 |
| R12 | accept 时 version 已变但文本仍可定位 | 尝试 rebase 成功则应用；失败 STALE_BASE |
| R13 | Worker 重试重复回调 succeeded | 不更新已 consumed 任务；不新建第二 revision 结果 |

---

## 五、与作者输入、WAL 的交织

### 5.1 生成期间输入（允许）

- 本地事务照常进 WAL。  
- Plugin 用 Mapping 推演 `anchor.from/to`。  
- `originalText` 用于校验：若 mapped 窗口文本 ≠ originalText（允许规范化空白差异策略需固定），标 `stale`。

### 5.2 接受与未同步本地变更

accept 前客户端应：

1. flush 待发 WAL（尽力）；  
2. 带上当前自认的 `client_base_version`；  
3. 服务端以 DB 版本为准。

若本地有未确认变更导致 version 认知落后：可能 STALE_BASE → 提示先等待同步或打开修订面板。

### 5.3 切换章节 / 关闭页

| 动作 | 预览 | 任务 |
|------|------|------|
| 切章 | dispose 本地 session | 默认 **不** cancel；succeeded 未消费可在原章修订面板处理 |
| 关标签 | 同上 | 同上 |
| 用户点「取消生成」 | dispose | **cancel** 任务 |

避免「切章杀任务」导致作者误取消长耗时生成；UI 可在原章返回时提示「有可用的 AI 结果」。

---

## 六、幂等键设计

### 6.1 推荐构成

```text
idempotency_key = hash(
  userId | workId | chapterId | kind |
  from | to | base_version | hash(selectionText) | paramsCanonical
)
```

或前端 UUID：**同一次用户意图**（含重试）复用；**新一次点击** 生成新 UUID。

| 方式 | 优点 | 缺点 |
|------|------|------|
| UUID 每意图 | 实现简单，与 M3a 示例一致 | 连点若未复用会双任务；依赖 L0 防连点 |
| 内容哈希 | 天然合并完全相同请求 | 参数微调即新键；需注意 hash 稳定序列化 |

**MVP 建议**：UUID + L0/L1 防连点 + S1 章节 inflight；与 M3a 文档「前端 UUID v4，重试沿用」一致。

### 6.2 重试策略

- 创建任务：网络失败用**同一 key**重试。  
- accept：网络失败用**同一 accept 请求幂等键**（可 `Idempotency-Key` 头）重试；服务端对已 consumed+accept 返回成功回放（含 server_version）。

---

## 七、SSE 与乱序

```text
onEvent(ev):
  if !session || ev.task_id !== session.taskId: return
  if session.status === 'applying': 仅记录，不回退状态
  switch ev.type:
    snapshot | progress → 更新进度条
    succeeded → 填 candidates，status=ready，重算 mapped
    failed → status=error
    cancelled → dispose
```

重连：先 GET task 状态，再订正 session；若已 consumed，强制 idle 并清预览。

---

## 八、限流与配额（章节 / 用户）

| 层级 | 建议 |
|------|------|
| 章节 inflight | S1：1 个 inline running/queued |
| 用户速率 | 可选：每分钟 N 次 create（防脚本） |
| 候选条数 | ≤3，不因「下一条」触发新请求 |
| 选区长度 | 上限拒绝，降峰值 |

限流响应 429，文案与现网 AI 任务一致。

---

## 九、客户端伪代码（摘要）

```ts
class InlineAISessionController {
  private session: InlineAISession | null = null;
  private epoch = 0;

  async start(kind: string, ctx: EditorCommandContext, params?: object) {
    if (!ctx.canWrite) throw new Error('READONLY');
    if (ctx.saveState === 'conflict' || ctx.saveState === 'restoring') throw new Error('BLOCKED');
    if (this.session && !isTerminal(this.session.status)) {
      const ok = await confirmDispose(this.session);
      if (!ok) return;
      await this.dispose({ cancelTask: this.session.status === 'loading' });
    }
    const myEpoch = ++this.epoch;
    this.session = {
      sessionEpoch: myEpoch,
      taskId: null,
      chapterId: ctx.chapterId,
      status: 'loading',
      anchor: {
        from: ctx.from,
        to: ctx.to,
        originalText: ctx.selectionText,
        baseVersion: /* from store */ 0,
      },
      candidates: [],
      activeIndex: 0,
      mapped: { from: ctx.from, to: ctx.to },
    };
    const key = crypto.randomUUID();
    const task = await api.createTask({ kind, idempotency_key: key, input: buildInput(ctx, params) });
    if (myEpoch !== this.epoch) return;
    this.session.taskId = task.task_id;
    this.subscribe(task.task_id, myEpoch);
  }

  async accept() {
    const s = this.session;
    if (!s || s.status === 'applying') return;
    if (!s.mapped) {
      toast('无法定位原文');
      return;
    }
    s.status = 'applying';
    try {
      const res = await api.inlineAccept(s.taskId!, {
        candidate_index: s.activeIndex,
        client_base_version: /* current */,
        mapped_from: s.mapped.from,
        mapped_to: s.mapped.to,
      });
      applyServerAck(res);
      await this.dispose({ cancelTask: false, skipDismiss: true });
    } catch (e) {
      if (is409(e, 'ALREADY_CONSUMED')) {
        await this.dispose({ cancelTask: false, skipDismiss: true });
      } else if (is409(e, 'STALE_BASE')) {
        s.status = 'stale';
      } else {
        s.status = 'ready';
      }
    }
  }
}
```

---

## 十、验收用例（并发专测）

| ID | Given | When | Then |
|----|-------|------|------|
| TC-ED-CC-01 | 无会话 | 快速双击润色 | 仅一个 task 创建或第二次被 UI 吞掉 |
| TC-ED-CC-02 | loading | 再开续写并确认取消 | 旧任务 cancelled 或不再驱动预览；新会话 epoch 更大 |
| TC-ED-CC-03 | ready | 连点接受 | 仅一次正文变更；第二次 ALREADY_CONSUMED 或 UI 忽略 |
| TC-ED-CC-04 | 同结果内联与面板同时接受 | 并行请求 | 恰好一次 accept 成功 |
| TC-ED-CC-05 | 无写权标签 | 调 start | 客户端拒绝；服务端 403 |
| TC-ED-CC-06 | 写权切换 | 旧标签 accept | 失败；新标签可 dismiss 脏预览 |
| TC-ED-CC-07 | 同章 S1 已有 running | 其它端创建 inline | 409 CHAPTER_INLINE_IN_FLIGHT |
| TC-ED-CC-08 | dispose 后旧 SSE succeeded | 事件到达 | 不重建预览 |
| TC-ED-CC-09 | 同 key 重试 create | 两次 POST | 同一 task_id |
| TC-ED-CC-10 | accept 成功后重放 accept | 同幂等 | 回放成功语义，不二次改文 |

可并入 [写作工作台正文编辑器验收用例](./写作工作台正文编辑器验收用例.md) 的 M-Ed-2 门禁。

---

## 十一、决策摘要（MVP 冻结）

| 项 | 决策 |
|----|------|
| 单页预览 | 严格单 session + epoch |
| 同章 inflight inline | **S1** 仅一个 queued/running |
| 切章是否 cancel 任务 | **否**（默认） |
| 结果消费 | `consumed_at` + action，accept/dismiss/面板互斥 |
| 接受锁 | 章节行锁 + task 行锁，固定顺序 |
| 幂等 | UUID 意图键 + 唯一约束；accept 可重放 |
| 与输入 | 允许；映射 + STALE_BASE |
| 多人实时 | 不做 |

---

## 十二、开放问题

1. **save_failed 时是否允许 start**：建议允许生成、禁止 accept，直至保存恢复。  
2. **IN_FLIGHT 时是否自动附着监听**：体验更好，但需防止误操作别人的意图（同账号多设备）；可仅同 `client_id` 附着。  
3. **面板与内联对「未消费 succeeded」的列表策略**：是否在修订列表展示「待内联确认」徽章。  
4. **S1 是否包含非 inline 的 chapter 级长任务**：建议不包含，仅 `inline_*` 前缀。

---

## 十三、文档同步

- M-Ed-2 详细设计 §6.5 指向本文展开。  
- 接口契约补充：`consumed_at`、`CHAPTER_INLINE_IN_FLIGHT`、`ALREADY_CONSUMED`、accept 幂等头。  
- 实现任务：在 M-Ed-2 的 T5/T7 中单列「并发闸与锁顺序」代码评审项。
