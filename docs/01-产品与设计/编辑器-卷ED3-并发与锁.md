# 编辑器 / 工作台 · 卷 ED3 · 并发与锁

> 版本：v1.0 · 状态：**N2 合并卷**（2026-12-21）  
> 簇：写作工作台正文编辑器 · M-Ed-2 并发权威  
> 源分册：并发控制策略 · 竞态处理 · 状态机 CAS · 乐观锁与并发锁  
> 产品/接口主设计见 [卷 ED2](./编辑器-卷ED2-M-Ed-2设计.md)  
> 门户：[编辑器与工作台-卷册门户](./编辑器与工作台-卷册门户.md)

---

## 卷册导读

| 部 | 锚点 | 原文件 |
|----|------|--------|
| 第一部 并发控制 | [#part-ed3-cc](#part-ed3-cc) | 写作工作台正文编辑器M-Ed-2并发控制策略.md |
| 第二部 竞态处理 | [#part-ed3-race](#part-ed3-race) | 写作工作台正文编辑器M-Ed-2竞态处理.md |
| 第三部 状态机 CAS | [#part-ed3-cas](#part-ed3-cas) | 写作工作台正文编辑器M-Ed-2状态机CAS实现.md |
| 第四部 乐观锁策略 | [#part-ed3-lock](#part-ed3-lock) | 写作工作台乐观锁与并发锁策略.md |

### 冲突裁决

1. 代码 + 契约 409 子码  
2. **本卷**（并发/竞态/CAS/锁）  
3. ED2 产品描述中的并发摘要  


---

## 第一部　M-Ed-2 并发控制策略 {#part-ed3-cc}

> 源分册：`写作工作台正文编辑器M-Ed-2并发控制策略.md`（N2；快照 `_archive/editor-cluster/2026-12-21-n2-ED3/`）

### 〇、并发问题域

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

### 一、控制原则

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

### 二、状态与所有权

#### 2.1 服务端：AITask 扩展字段（并发相关）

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

#### 2.2 客户端：InlineAISession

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

#### 2.3 章节写权租约（既有）

沿用总设计 §7.4：

- 同浏览器同章节仅一个标签持有写权；  
- 无写权：只读浏览，**禁止** `start` / `inline-accept`；  
- 接管写权时：新持有者应 `dismiss` 或作废本页未消费预览，并与服务端 `base_version` 对齐后再开 AI。

---

### 三、分层闸门

#### 3.1 L0 — UI / 命令层（同步）

| 检查 | 失败行为 |
|------|----------|
| `canWrite` | 禁用 AI 菜单；run 直接 return |
| `saveState ∈ {conflict, restoring, save_failed?}` | 禁用；save_failed 是否允许仅生成不允许接受——**建议生成可、接受不可**，避免在未知持久化上应用 |
| 已有 session 且 status∈{loading,ready,stale,applying} | 弹出确认：放弃预览 / 取消生成 |
| 选区超长 | 422 级提示，不发请求 |

#### 3.2 L1 — SessionController（单页互斥）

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

#### 3.3 L2 — 服务端创建任务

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

#### 3.4 L3 — inline-accept 临界区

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

条件更新 SQL、消费轴与生命周期轴分离、`transitionStatus` / `casConsume` 参考实现见 [M-Ed-2 状态机 CAS 实现](./编辑器-卷ED3-并发与锁.md#part-ed3-cas)。保存路径乐观锁冲突重试与全局锁顺序见 [乐观锁与并发锁策略](./编辑器-卷ED3-并发与锁.md#part-ed3-lock)。

#### 3.5 L4 — dismiss / 面板 reject

- `inline-dismiss`：`consumed_at` + `dismiss`；不改正文。  
- 修订面板 reject 全部 op：若 task 尚未 consumed，同时标记 `consume_action=reject_via_panel`。  
- 已 accept 的 task 上 dismiss → 409 ALREADY_CONSUMED。

---

### 四、竞态矩阵（核心）

> 时序、检测谓词、裁决算法与不变量 I1–I6 见专文 [M-Ed-2 竞态处理](./编辑器-卷ED3-并发与锁.md#part-ed3-race)。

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

### 五、与作者输入、WAL 的交织

#### 5.1 生成期间输入（允许）

- 本地事务照常进 WAL。  
- Plugin 用 Mapping 推演 `anchor.from/to`。  
- `originalText` 用于校验：若 mapped 窗口文本 ≠ originalText（允许规范化空白差异策略需固定），标 `stale`。

#### 5.2 接受与未同步本地变更

accept 前客户端应：

1. flush 待发 WAL（尽力）；  
2. 带上当前自认的 `client_base_version`；  
3. 服务端以 DB 版本为准。

若本地有未确认变更导致 version 认知落后：可能 STALE_BASE → 提示先等待同步或打开修订面板。

#### 5.3 切换章节 / 关闭页

| 动作 | 预览 | 任务 |
|------|------|------|
| 切章 | dispose 本地 session | 默认 **不** cancel；succeeded 未消费可在原章修订面板处理 |
| 关标签 | 同上 | 同上 |
| 用户点「取消生成」 | dispose | **cancel** 任务 |

避免「切章杀任务」导致作者误取消长耗时生成；UI 可在原章返回时提示「有可用的 AI 结果」。

---

### 六、幂等键设计

#### 6.1 推荐构成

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

#### 6.2 重试策略

- 创建任务：网络失败用**同一 key**重试。  
- accept：网络失败用**同一 accept 请求幂等键**（可 `Idempotency-Key` 头）重试；服务端对已 consumed+accept 返回成功回放（含 server_version）。

---

### 七、SSE 与乱序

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

### 八、限流与配额（章节 / 用户）

| 层级 | 建议 |
|------|------|
| 章节 inflight | S1：1 个 inline running/queued |
| 用户速率 | 可选：每分钟 N 次 create（防脚本） |
| 候选条数 | ≤3，不因「下一条」触发新请求 |
| 选区长度 | 上限拒绝，降峰值 |

限流响应 429，文案与现网 AI 任务一致。

---

### 九、客户端伪代码（摘要）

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

### 十、验收用例（并发专测）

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

可并入 [写作工作台正文编辑器验收用例](./编辑器-卷ED5-验收与周边.md#part-ed5-tc) 的 M-Ed-2 门禁。

---

### 十一、决策摘要（MVP 冻结）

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

### 十二、开放问题

1. **save_failed 时是否允许 start**：建议允许生成、禁止 accept，直至保存恢复。  
2. **IN_FLIGHT 时是否自动附着监听**：体验更好，但需防止误操作别人的意图（同账号多设备）；可仅同 `client_id` 附着。  
3. **面板与内联对「未消费 succeeded」的列表策略**：是否在修订列表展示「待内联确认」徽章。  
4. **S1 是否包含非 inline 的 chapter 级长任务**：建议不包含，仅 `inline_*` 前缀。

---

### 十三、文档同步

- M-Ed-2 详细设计 §6.5 指向本文展开。  
- 接口契约补充：`consumed_at`、`CHAPTER_INLINE_IN_FLIGHT`、`ALREADY_CONSUMED`、accept 幂等头。  
- 实现任务：在 M-Ed-2 的 T5/T7 中单列「并发闸与锁顺序」代码评审项。


---

## 第二部　M-Ed-2 竞态处理 {#part-ed3-race}

> 源分册：`写作工作台正文编辑器M-Ed-2竞态处理.md`（N2；快照 `_archive/editor-cluster/2026-12-21-n2-ED3/`）

### 〇、竞态是什么（在本系统里）

一次「正确的内联 AI 闭环」要求同时成立：

1. **至多一个**驱动当前编辑器装饰的 session；  
2. **至多一次**把某 `task_id` 的候选写入正文；  
3. 写入位置对应的是**用户意图中的那句原文**（或明确失败，而非静默写错段）；  
4. 任意重试、SSE 重放、面板并行操作都**不破坏** 1–3。

竞态 = 多个事件在「检测 → 决策 → 生效」之间交错，使上述不变量在某一瞬间看似仍成立、生效后却被打破。处理思路不是「禁止一切并行」，而是：

| 手段 | 用途 |
|------|------|
| **防止** | UI 闸、S1 inflight、单 session |
| **检测** | epoch、taskId、consumed、文本指纹、version |
| **裁决** | 先到者赢 + 409 回放；或全部失败转人工 |
| **收敛** | 最终服务端状态可解释；客户端以拉取/ack 对齐 |

---

### 一、竞态族总览

```text
A. 意图重复族     双击、重试、同 key
B. 会话更替族     loading 中再开、dispose 与 SSE
C. 消费竞争族     连点 accept、内联×面板、dismiss×accept
D. 文档漂移族     生成中编辑、accept 时 version 变化
E. 写权迁移族     多标签租约、只读误操作
F. Worker 重复族  回调两次 succeeded、重复入队
```

每族下面：时序 → 风险 → 检测 → 裁决 → 用户感知。

---

### 二、族 A — 意图重复（双击 / 重试）

#### A1 双击「润色」（R1）

```text
t0  click1 → L0 通过 → start() epoch=1 → POST create key=K1
t1  click2 → L0 见 session.loading → 吞掉 或 确认框
```

**风险**：L0 若只靠按钮 disabled 的 React 状态，在 `setState` 前第二击仍可能通过。

**检测 / 防止**：

1. **同步闸**：`Controller.start` 入口第一行设 `this.starting = true`（同步标志，非 React state）；结束或进入 loading 绑定 task 后清除。  
2. 第二击见 `starting || session` 直接 return。  
3. 若两击都发出 POST：必须 **同一 idempotency_key**（同一次 pointerdown 意图）或第二次换 key 但吃 S1 409。

**裁决**：

| 情况 | 结果 |
|------|------|
| 同 key 两次 POST | DB UNIQUE → 同一 task，一次入队 |
| 异 key 两次 POST | S1：第二笔 `CHAPTER_INLINE_IN_FLIGHT` |
| 仅一笔成功 | 正常 loading |

**用户感知**：无双预览；无双计费（同 key）或第二次提示「已有生成进行中」。

#### A2 网络重试同 key（R10）

```text
t0  POST create K1 → 超时（服务端已提交）
t1  客户端重试 POST create K1
```

**裁决**：`ON CONFLICT idempotency_key` 返回已有任务行；若 `queued|running|succeeded` 均视为成功附着，**禁止**再 `queue.add`。

**注意**：若第一笔仍在事务未提交时第二笔插入，依赖 UNIQUE 约束让一笔失败并转为读已有行；实现须 catch unique violation 后 SELECT。

---

### 三、族 B — 会话更替与迟到事件

#### B1 loading 中开启另一 AI 动作（R2）

```text
t0  session epoch=1 loading task=T1
t1  用户确认「取消并继续」
t2  dispose(cancelTask=true) → epoch=2 → session=null → cancel T1
t3  start() epoch=3 loading task=T2
t4  T1 的 SSE succeeded 到达（取消竞态：Worker 已接近完成）
```

**风险**：T1 成功事件把 T2 的 UI 刷成 T1 的候选。

**检测**：

```text
onSSE(ev):
  if session == null: ignore
  if ev.task_id != session.taskId: ignore
  if ev 携带的 epoch（若有）!= session.sessionEpoch: ignore
```

客户端订阅时应闭包绑定 `(taskId, epoch)`；cancel 仅 best-effort，**不以 cancel 完成作为安全条件**。

**裁决**：

- T1 succeeded 但 session 已指向 T2 → **忽略**；  
- T1 未 consumed → 可留在服务端供修订面板，或由 cancel 路径标记 cancelled（若 Worker 已 succeeded 则 cancel 无效，走 dismiss 策略）。

**用户感知**：只见 T2 预览；可选 toast「上一任务结果已保留在修订记录」（若产品要暴露）。

#### B2 dispose 后 succeeded 迟到（R7 / TC-ED-CC-08）

```text
t0  ready task=T1
t1  用户切章 → dispose → session=null，未 cancel
t2  SSE T1 succeeded（或重连 snapshot）
```

**裁决**：无 session 且当前 `chapterId` 不匹配 → 忽略装饰；可写「章级未读 AI 结果」轻量标记（P2）。

**禁止**：在错误章节重建预览条。

#### B3 applying 中收到 failed/cancelled

```text
t0  accept 发出 → status=applying
t1  迟到的 failed 事件（错误重放）
```

**裁决**：`status===applying` 时非 accept-ack 事件只记日志，**不**把状态打回 error（避免「已成功写入却显示失败」）。accept 的 HTTP 响应才是收敛源。

---

### 四、族 C — 消费竞争（谁先 accept / dismiss）

#### C1 连点接受（R3 / TC-ED-CC-03）

```text
t0  ready
t1  accept click1 → status=applying → POST accept
t2  accept click2 → status 已是 applying → return
t3  HTTP1 成功 → consumed
t4  若 click2 仍发出 → 409 ALREADY_CONSUMED
```

**检测**：

- 客户端：`applying` 同步标志 + 按钮 disabled；  
- 服务端：`consumed_at IS NULL` 在同一行锁下更新。

**裁决**：第一次 wins；第二次 409。客户端对 ALREADY_CONSUMED：**若本地已 apply ack 则当成功；若未 apply 则 GET 章节文档对齐**（防止「以为失败而重复生成」）。

#### C2 内联 accept × 修订面板 accept（R4 / TC-ED-CC-04）

```text
t0  task T succeeded，未消费；内联 ready；面板可见同一结果
t1  内联 POST accept
t2  面板 POST accept（或 M2 operation accept）
```

**风险**：双写正文。

**检测 / 裁决**：

两侧最终必须汇入**同一消费点**：

| 方案 | 做法 |
|------|------|
| **推荐** | 面板对「inline 来源且未物化 revision_set」的结果也走 `inline-accept` 或共享 `consumeTask(task_id)`；正文应用只在这一处 |
| 兼容 | 若面板先创建 revision_set 再 accept op，则创建 set 时即 `consumed_at=now, action=panel_bind`，内联 accept 见 consumed → 409 |

**不变量**：任意路径 `consume` 成功次数 ≤ 1，且正文应用次数 = 1。

**用户感知**：一方 toast 成功；另一方「结果已处理」。

#### C3 dismiss × accept

```text
t0  ready
t1  用户点拒绝 → POST dismiss
t2  同时（误触）accept → POST accept
```

**裁决**：行锁下谁先更新 `consumed_at` 谁赢。

- dismiss 先：accept → 409 ALREADY_CONSUMED（action=dismiss），正文不变；  
- accept 先：dismiss → 409，正文已变；客户端 dismiss 409 时若 action=accept 则拉取正文对齐。

#### C4 accept 成功但响应丢失 + 用户再点

与 C1 类似；依赖 **accept 幂等键回放**：已 consumed+accept 时返回 **200 + 同一 server_version 摘要**，而非 409（可选策略）。

| 策略 | 行为 | 选用 |
|------|------|------|
| 严格 409 | 客户端需 GET 自愈 | 简单 |
| **回放 200（推荐）** | 重试友好 | 与创建任务幂等体验一致 |

---

### 五、族 D — 文档漂移（生成中编辑与版本）

#### D1 选区前插入（R5）

```text
t0  anchor [100,160) text="青云剑"
t1  用户在 pos=50 插入 10 字
t2  Mapping: [100,160) → [110,170)
t3  窗口文本仍为「青云剑」→ mapped 有效，可不标 stale
```

**检测**：`doc.textBetween(mapped.from, mapped.to) === originalText`（规范化规则固定：是否折叠空白在实现中写死一种）。

#### D2 选区内容被改（R6）

```text
t0  anchor 原文「青云剑」
t1  用户改选区为「青云刀」
t2  文本指纹失败 → stale
t3  用户仍点接受
```

**裁决选项**：

| 选项 | 行为 | MVP |
|------|------|-----|
| **硬失败** | 拒绝 accept，提示重新生成 | **推荐** |
| 软应用 | 在 mapped 位置强制替换当前文本 | 易误伤 |
| 转面板 | 打开修订，人工看 diff | 可作次要按钮 |

服务端即使收到 accept，也应用 `expected_text`（发起时 snapshot）与当前位置文本比对；不一致 → 409 `TEXT_MISMATCH`（补充 STALE_BASE 族）。

#### D3 版本前进但文本仍匹配（R12）

```text
t0  base_version=12 发起
t1  用户在文末编辑 → version=13
t2  选区原文未变
t3  accept client_base_version=13 或 12
```

**服务端**：

1. 锁章；  
2. 用 `mapped_from/to` + `expected_text` 校验；  
3. 文本 OK 则按**当前 doc** 生成 replace op 并应用，version++；  
4. 不必要求 client_base_version 相等，但可作乐观并发提示。

若只传了旧 from/to 且未重映射，服务端应用错误区间 → 必须带 expected_text 校验。

#### D4 本地 WAL 未冲刷就 accept

```text
t0  本地已输入未同步，client 以为 version=12，server=11
t1  accept
```

**裁决**：accept 前 `await flushPending()` 超时则提示「请等待同步」；强行 accept 时以 server 为准，可能 TEXT_MISMATCH。

---

### 六、族 E — 写权迁移

#### E1 只读标签发起（R8）

仅 UI 不够：服务端 create / accept 均校验「请求者持有该章写权租约或等价权限」。

#### E2 接管写权（R9）

```text
t0  TabA 写权 + ready 预览
t1  TabB 接管写权
t2  TabA 收到 lease_lost
t3  TabA 点接受
```

**裁决**：

- TabA：`canWrite=false`，冻结 session（保留只读预览或灰化操作条），accept 本地拒绝；  
- 服务端：accept 校验租约失败 → 403；  
- TabB：不自动继承 TabA 的预览 DOM；可列出「未消费任务」自行打开。

**风险**：TabA lease_lost 事件晚于 accept POST。

**检测**：服务端租约 fencing token；accept 必须带 `lease_token`，不匹配则 403。即使 TabA UI 未更新，服务端仍拒。

---

### 七、族 F — Worker 与队列重复

#### F1 重复 succeeded 回调（R13）

```text
t0  Worker 完成 → 写 candidates → status=succeeded
t1  进程重试 → 再次走完成逻辑
```

**裁决**：

```text
if status == succeeded: return existing result  -- 幂等完成
if consumed_at IS NOT NULL: return  -- 不改结果、不新建 revision
```

完成路径与 consume 路径都只追加事件序号，不回写覆盖 candidates（除非明确的 admin 修复工具）。

#### F2 取消与完成交叉

```text
t0  cancel 请求
t1  Worker 同时 succeeded
```

**裁决优先级（服务端状态机单向）**：

```text
queued → running → succeeded|failed|cancelled
```

- 已 `succeeded` 的 cancel → 空操作或 409；结果仍可 dismiss；  
- 已 `cancelled` 的 succeed 回调 → **丢弃**（以 DB 状态为准，compare-and-swap 更新）。

使用 `UPDATE ... WHERE status = 'running'` 使 succeeded 与 cancel 互斥胜出。

**SQL / 事务级实现**（双轴 CAS、锁顺序、事件序、反模式）见 [M-Ed-2 状态机 CAS 实现](./编辑器-卷ED3-并发与锁.md#part-ed3-cas)。

---

### 八、统一裁决表（实现速查）

| 冲突双方 | 胜者 | 负方结果码 | 客户端动作 |
|----------|------|------------|------------|
| 双 create 同 key | 已有行 | 200 附着 | 订阅已有 task |
| 双 create 异 key（S1） | 先 inflight | 409 IN_FLIGHT | 提示或附着 |
| 双 accept | 先 consumed | 409 ALREADY_CONSUMED 或回放 200 | 对齐正文 |
| accept vs dismiss | 先 consumed | 409 | 按 action 对齐 |
| SSE 旧 task vs 新 session | 新 session | （丢弃事件） | 无 |
| lease 丢失 vs accept | 服务端租约 | 403 | 冻结 UI |
| 文本漂移 vs accept | 安全失败 | 409 TEXT_MISMATCH / STALE_BASE | 重新生成或去面板 |
| cancel vs succeeded | CAS 胜者 | 见 §七 | 以 GET task 为准 |

---

### 九、关键不变量（测试可证伪）

```text
I1  ∀ chapter: count(session with active decorations) ≤ 1 per editor instance
I2  ∀ task_id: count(successful body-apply from task) ≤ 1
I3  ∀ task_id: consumed_at ≠ null ⇒ status = succeeded
I4  accept 成功 ⇒ 正文变更与 candidate[active] 一致（schema 规范化后）
I5  epoch 不匹配的事件不改变 session
I6  !canWrite ⇒ 不存在成功的 inline-accept
```

集成测试应直接断言 I2/I5/I6；UI 测试覆盖 I1。

---

### 十、推荐实现顺序（竞态硬化）

1. **同步 starting 闸 + session 单例**（消灭双击双 session）  
2. **idempotency_key UNIQUE + 完成路径 CAS**（消灭双任务双结果）  
3. **consumed 行锁 + accept/dismiss 统一入口**（消灭双写正文）  
4. **SSE taskId+epoch 过滤**（消灭幽灵预览）  
5. **expected_text + mapped 校验**（消灭写错段）  
6. **lease_token 上 accept**（消灭只读写入）  
7. 再补 rebase / 回放 200 等体验项  

---

### 十一、与并发专文、验收的关系

| 文档 | 职责 |
|------|------|
| 并发控制策略 | 闸门分层、S1、字段、原则 |
| **本文** | 竞态时序、检测谓词、裁决与不变量 |
| 验收用例 TC-ED-CC-* / AI-04+ | 可自动化与手测条目 |

建议在 M-Ed-2 编码中为 I2 增加 API 级并发测试（两 HTTP 客户端并行 accept）。

---

### 十二、开放问题

1. **accept 幂等失败用 409 还是回放 200**：推荐回放 200，需在接口契约写明。  
2. **TEXT_MISMATCH 是否允许「强制替换」高级选项**：默认关闭，避免误伤。  
3. **未消费 succeeded 是否在修订列表统一展示**：影响 C2 发现性，不影响不变量。  
4. **跨设备同用户 S1**：同章另一设备 409 是否展示「其他设备正在生成」——需要 task 列表读权限。

---

### 十三、文档同步

- 并发专文 §四 矩阵指向本文展开。  
- M-Ed-2 详细设计 §6.5 可并列链接本文。  
- 接口契约补充：`TEXT_MISMATCH`、`lease_token`、accept 回放语义。


---

## 第三部　M-Ed-2 状态机 CAS 实现 {#part-ed3-cas}

> 源分册：`写作工作台正文编辑器M-Ed-2状态机CAS实现.md`（N2；快照 `_archive/editor-cluster/2026-12-21-n2-ED3/`）

### 〇、CAS 在本系统的含义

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

### 一、任务生命周期状态机

#### 1.1 合法转移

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

#### 1.2 转移的 CAS SQL 模板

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

#### 1.3 Retry

M3a：失败/取消可重试。两种实现择一写死：

| 策略 | 做法 | CAS |
|------|------|-----|
| **新任务行（推荐）** | 新 UUID + 新 idempotency_key | 无旧行回写竞争 |
| 行内复位 | `failed\|cancelled → queued` | `WHERE status IN ('failed','cancelled')` 清 error 再入队 |

Inline 场景推荐 **新任务行**，避免与「已 succeeded 未消费」语义纠缠。

---

### 二、消费轴 CAS（M-Ed-2 核心）

#### 2.1 字段

```text
consumed_at      timestamptz NULL
consume_action   varchar NULL  CHECK IN ('accept','dismiss','reject_via_panel')
consumed_by      uuid NULL
```

#### 2.2 消费 CAS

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

> **实现注记（2026-12-22 · D-3 B2）**：选区接受候选已按本节落地——`ai_tasks` 增 `consumed_at` / `consume_action`（迁移 `1762800003300`），`selection-task.service.ts` 在 `chapter → task` 锁序内执行 `UPDATE ... WHERE consumed_at IS NULL` CAS，成功才物化 `revision_set`；已消费同候选同 `base_version` 返回 200 回放。`consumed_by` 列未落，B2 范围仅两列。

#### 2.3 Accept 与写正文的事务边界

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

#### 2.4 幂等回放（推荐）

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

正文保存路径的**乐观锁 version CAS、冲突变基重试、与 accept 悲观锁分工、全局锁顺序与死锁**见 [乐观锁与并发锁策略](./编辑器-卷ED3-并发与锁.md#part-ed3-lock)。

---

### 三、事件序 `event_seq` 与 CAS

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

### 四、S1 同章 inflight 与 CAS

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

### 五、客户端 Session「软 CAS」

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

### 六、完整路径上的 CAS 点清单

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

### 七、TypeScript 参考实现（服务端）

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

### 八、与竞态族的对应

| 竞态 | CAS 点 |
|------|--------|
| A 双击 / 重试 | idempotency UNIQUE + starting 软闸 |
| B 旧 SSE | epoch 软 CAS |
| C 双 accept | consumed CAS / 行锁 |
| D 文本漂移 | 事务内校验，失败不 CAS 消费（或先校验后写正文再消费） |
| E 写权 | 租约校验在同一事务，失败不消费 |
| F cancel×succeed | status CAS 互斥 |

---

### 九、测试要点

| 用例 | 做法 | 期望 |
|------|------|------|
| 并行 queued→running | 两 worker 同 task | 仅一行 RUNNING 转移成功 |
| cancel vs succeed | 并发 UPDATE | 仅一终态 |
| 并行 consume | 两 accept | 仅一次 consumed；一次正文变更 |
| 软 CAS | dispose 后 fire succeeded | UI 不更新 |
| 回放 | 第二次 accept | 200 回放或 409 且正文不变 |

可用 pg 事务交叉或测试里 `SELECT pg_sleep` 插桩扩宽窗口。

---

### 十、反模式

| 反模式 | 问题 |
|--------|------|
| 先 `find` 再 `if status==queued` 再 `save` | 两请求同时通过 if |
| 无 WHERE 的 status 赋值 | 覆盖终态 |
| 先 consumed 再校验文本失败 | 分裂态 |
| 锁顺序 chapter/task 不一致 | 死锁 |
| 客户端只靠 React state 防双击 | 同步双击穿透 |
| Worker 在 CAS 前调用付费模型 | cancel 后仍计费（可用「先 claim 再调用」降低，无法完全消除） |

---

### 十一、落地检查清单

- [ ] 所有 status 变更走 `transitionStatus` / 等价 SQL  
- [ ] consume 唯一入口 `casConsume` 或锁内赋值  
- [ ] Worker claim 失败不调用模型（尽量）  
- [ ] cancel 与 succeed 互斥已测  
- [ ] 双 accept 已测  
- [ ] 客户端回调全部带 epoch  
- [ ] 锁顺序文档化并 code review  
- [ ] 接口错误码：`ALREADY_CONSUMED` / `CHAPTER_INLINE_IN_FLIGHT` / `TEXT_MISMATCH` / `STALE_BASE`

---

### 十二、文档同步

- 竞态处理文中 F 族、统一裁决表指向本文 SQL 级实现。  
- 并发策略 L3/L4 指向本文事务边界。  
- 接口契约与 M3a 任务表迁移：补 `consumed_*` 列与部分索引（若采用）。


---

## 第四部　乐观锁与并发锁策略 {#part-ed3-lock}

> 源分册：`写作工作台乐观锁与并发锁策略.md`（N2；快照 `_archive/editor-cluster/2026-12-21-n2-ED3/`）

### 〇、问题与目标

写作工作台同时存在：

| 负载 | 特征 |
|------|------|
| 高频自动保存 | 单作者、同章、短事务、可合并 |
| 内联 AI accept | 低频、必须与任务消费原子绑定 |
| 多标签 / 弱跨设备 | 写权租约 + 版本冲突 |
| Worker 状态机 | 无「章节内容」语义，纯状态 CAS |

**目标**：

1. 自动保存在轻微并发下**可自动收敛**（重试或合并），不轻易进「版本冲突」死胡同。  
2. AI accept / 修订应用在并发下**绝不双写**，冲突时语义明确（409 码可区分）。  
3. 锁持有时间短，锁顺序全局一致，可证明无死锁环。  
4. 重试有上限、有退避、有幂等键，不放大上游模型与 DB 压力。

---

### 一、两种锁模型怎么分工

#### 1.1 乐观锁（Optimistic）

**载体**：章节 `version`（整数单调递增）+ 请求中的 `base_version` / `client_base_version`。

```text
读：拿到 doc + version = V
改：基于 V 计算 operations / 新 doc
写：UPDATE chapters SET doc=…, version=V+1
    WHERE id=? AND version=V
→ 0 行：冲突（他方已写到 V' > V）
```

**适用**：

- 作者正文自动保存 / 同步 WAL  
- 不持锁的「先读后改」长思考路径（模型生成期间**不**持章锁）

**不适用单独使用**：

- 「消费任务 + 改正文」若拆成无锁的两步，会与另一 accept 竞态（须加悲观或 CAS 消费轴）

#### 1.2 悲观锁（Pessimistic）

**载体**：`SELECT … FOR UPDATE`（事务内行锁）。

**适用**：

- `inline-accept` / 修订 accept 应用正文  
- 写权租约交接临界区  
- 需要同一事务内读 doc + 写 doc + 标 consumed 的路径  

**持锁期间禁止**：

- 调用外部 LLM  
- 长时间 CPU diff 整本百万字（应在锁外算好或锁内只做有界 apply）

#### 1.3 CAS 条件更新

见 [状态机 CAS 实现](./编辑器-卷ED3-并发与锁.md#part-ed3-cas)。可与悲观锁叠加：先 `FOR UPDATE` 再改，或仅靠 `UPDATE WHERE status=?`。

---

### 二、资源与锁顺序（防死锁）

全局规定**有向无环**的加锁顺序（编号小者优先）：

```text
L1  author / session 鉴权对象（通常无行锁）
L2  work（仅当跨章批量时）
L3  chapter                    ← 正文与 version
L4  ai_task                    ← 状态与 consumed
L5  revision_set / 其它子资源
```

| 路径 | 顺序 |
|------|------|
| 普通保存 | 只锁或只 CAS **chapter** |
| inline-accept | **chapter → task** |
| 仅 dismiss 任务 | 只 **task** |
| 创建任务 + S1 inflight | **chapter**（可选 inflight 字段）→ insert **task** |
| 租约接管 | **chapter** 上租约字段（或独立 lease 行，但顺序仍挂在 chapter 键下） |

**禁止**：任一代码路径 `task → chapter` 加锁。

死锁检测：集成测试中故意反向加锁应能在 review 被拒；PG 死锁时回滚事务并返回 503/409 可重试，**不**当业务成功。

---

### 三、乐观锁：保存路径

#### 3.1 写条件

```sql
UPDATE chapters
SET document = $doc,
    version = version + 1,
    content_hash = $hash,
    updated_at = now()
WHERE id = $id
  AND version = $base_version
RETURNING version;
```

`RETURNING` 空 → **VERSION_CONFLICT**。

#### 3.2 与 WAL / change_id

- 客户端带 `change_id`：服务端先按 change_id 去重，已确认则**回放成功**（不升 version）。  
- 未确认且 version 冲突 → 走 §四 重试策略，而不是静默覆盖。

#### 3.3 冲突类型细分

| 码 / 情况 | 含义 | 自动重试？ |
|-----------|------|------------|
| `VERSION_CONFLICT` | `base_version` 落后 | 条件允许时是 |
| `IDEMPOTENT_REPLAY` | 同 change_id 已应用 | 否（直接成功回放） |
| `LEASE_REQUIRED` / 403 | 无写权 | 否 |
| `TEXT_MISMATCH` | AI accept 原文不符 | 否 |
| `ALREADY_CONSUMED` | 任务已消费 | 否（或成功回放） |
| `CHAPTER_INLINE_IN_FLIGHT` | S1 | 否（附着或等待） |

---

### 四、乐观锁冲突重试策略

#### 4.1 总则

```text
可自动重试 ≡ 操作幂等可重建 ∧ 冲突原因是「版本落后」∧ 未超上限 ∧ 非业务语义冲突
```

| 操作 | 默认可自动重试？ | 说明 |
|------|------------------|------|
| 作者键入同步（ops 基于 mapping） | **是**（有限次） | 变基后重放 |
| 整章快照式 PUT 覆盖 | **慎** | 易丢他方编辑；优先 ops |
| inline-accept | **否**（默认） | 需 expected_text；失败转用户 |
| dismiss | 是（幂等） | 已消费则回放 |
| 创建 AI 任务 | 同 key 重试是 | 异 key 否 |

#### 4.2 作者保存：变基重试（Rebase Retry）

```text
attempt = 0
loop:
  send ops with base_version = V, change_id = C
  if 200: done
  if IDEMPOTENT_REPLAY: done
  if VERSION_CONFLICT:
    attempt++
    if attempt > MAX_SAVE_RETRY: surface conflict UI; break
    fetch server doc + version = V'
    if 无法变换基（无公共祖先 / 非 ops 通道）: surface conflict UI; break
    rebase local pending ops onto V'
    backoff(attempt)
    continue
  else: surface error; break
```

**参数（建议默认）**：

| 参数 | 值 | 说明 |
|------|-----|------|
| `MAX_SAVE_RETRY` | 3～5 | 超出进三方/冲突 UI |
| 退避 | 全抖动：`min(200ms * 2^attempt, 2s) * random(0.5,1)` | 防惊群；详见 [指数退避与 ZooKeeper 说明](./基建附录-卷INFRA-分布式锁与退避.md#part-infra-zk-overview) |
| 重试预算总时间 | ≤ 5s | 自动保存不堵死输入 |

**变基失败**：保留本地 WAL，UI 进入 `conflict`，提供差异合并（总设计 §8），**禁止**自动以本地快照强行 PUT。

#### 4.3 何谓「可变基」

| 客户端形态 | 策略 |
|------------|------|
| 持有 ProseMirror step 日志 | 对 server 新步骤做 `Mapping`，变换 pending steps |
| 仅有整章快照 | 无法安全自动重试 → 冲突 UI 或三方合并 |
| 仅有纯文本 | 不支持自动重试 |

M1 基座以 step/ops 为准时，自动重试才打开。

#### 4.4 AI inline-accept：不自动重试 version 冲突

```text
accept:
  if TEXT_MISMATCH / STALE_BASE / TEXT drift:
    → 不重试；预览标 stale；用户重新生成或去修订面板
  if ALREADY_CONSUMED + action=accept:
    → 回放成功（对齐正文）
  if VERSION_CONFLICT（少见，因持锁）:
    → 视为实现缺陷或锁外读脏；不盲重试 apply
  if 502/503/网络:
    → 同 Idempotency-Key 重试 accept HTTP（§4.5）
```

生成阶段（模型）在锁外；**只有 apply 在锁内**。模型失败重试属任务层（BullMQ / 用户重试），与章节乐观锁无关。

#### 4.5 HTTP 层重试（与业务重试分离）

| 失败 | 客户端 |
|------|--------|
| 网络超时、连接重置 | 同幂等键重试；指数退避 |
| 429 | 尊重 `Retry-After` |
| 409 业务码 | **按码分支**，不统一重试 |
| 500 未知 | 有限次 + 展示 request_id；保存类不丢 WAL |

**Accept 幂等重试**：

```text
Idempotency-Key: accept:{taskId}:{candidateIndex}:{mappedHash}
```

服务端已消费且 action=accept → 200 回放，不二次 `version++`。

---

### 五、并发锁：临界区设计

#### 5.1 章节保存临界区（乐观为主）

```text
事务短:
  UPDATE … WHERE version = $base
无长 FOR UPDATE（可选：极高竞争下对 chapter 短锁，一般不必）
```

单作者场景冲突率低；多标签靠**写权租约**把写者减到 1，进一步降低乐观冲突。

#### 5.2 Accept 临界区（悲观 + 消费 CAS）

```text
BEGIN
  SELECT * FROM chapters WHERE id=$c FOR UPDATE;   -- L3
  SELECT * FROM ai_tasks WHERE id=$t FOR UPDATE;   -- L4
  -- 校验 lease_token、status、consumed_at、expected_text
  -- apply document, version = version + 1
  -- consumed_at = now(), action = accept
COMMIT  -- 目标 < 50ms～200ms 量级（不含 LLM）
```

锁内只做：JSON 应用、哈希、索引维护。大 diff 在锁外预计算时，锁内仍须用锁内读到的 doc 再校验一遍 expected_text。

#### 5.3 任务状态临界区（CAS，可不 FOR UPDATE）

```sql
UPDATE ai_tasks SET status='running' WHERE id=$id AND status='queued'
```

高并发 claim 下可选 `FOR UPDATE SKIP LOCKED` 模式抢任务（若将来多 worker 抢同一队列行）；BullMQ 已用 job 级租约时，以队列租约为准，DB CAS 为二道防线。

#### 5.4 租约（Lease）与 fencing

```text
chapter_lease:
  holder_client_id
  token (单调或随机 fencing)
  expires_at
```

- 心跳续约；超时可被接管。  
- **所有写正文请求必须带 token**；不匹配 → 403，不重试到成功。  
- 接管者：`FOR UPDATE` chapter → 检查过期 → 新 token → 旧持有者后续写全部失败。

旧标签上的自动保存重试遇到 403 → 停转、变只读，**禁止**用旧 token 打满重试。

---

### 六、重试状态机（客户端保存）

```text
idle ──save──► sending
                │
                ├─200/replay──► idle (acked)
                │
                ├─VERSION_CONFLICT──► rebasing ──► sending (attempt+1)
                │                         │
                │                         └─ cannot ──► conflict_ui
                │
                ├─403 lease──► readonly
                │
                └─network──► backoff ──► sending (same change_id)
                              │
                              └─ budget exceeded ──► save_failed
```

与顶栏/底栏 `saveState` 对齐：`conflict` / `save_failed` / `synced` 等（总设计 §5.3）。重试中可显示「同步中」，**不得**显示「已同步」。

---

### 七、服务端并发参数建议

| 参数 | 建议 |
|------|------|
| 事务 isolation | `READ COMMITTED` 足够配合 `FOR UPDATE` / version CAS |
| `lock_timeout` | 2～5s，避免无限等 | 
| `statement_timeout` | accept/保存有界 |
| 死锁 | 回滚 + 503 `DEADLOCK_RETRY` 一次客户端重试（仅幂等请求） |
| 连接池 | Worker 与 API 分离，避免 Worker 占满导致保存阻塞 |

---

### 八、与 M-Ed-2 的衔接表

| M-Ed-2 场景 | 锁 | 冲突 | 重试 |
|-------------|----|------|------|
| 生成中作者输入 | 无章锁 | 本地 mapping | 无 |
| create task | S1 / UNIQUE | IN_FLIGHT / 同 key | 同 key 附着 |
| SSE 更新预览 | 软 epoch | 丢弃 | 无 |
| accept | chapter+task 悲观 | TEXT_MISMATCH / CONSUMED | HTTP 幂等回放；不自动变基正文 |
| 同时保存 + accept | 都动 chapter version | 一方等待锁或 version CAS | 保存可 rebase；accept 校验文本 |

**顺序建议**：accept 事务内 `version++` 与保存 CAS 共用同一 version 列，故 accept 与保存互斥于行锁或版本条件，不会丢步。

---

### 九、伪代码：保存重试器

```ts
async function flushChange(change: PendingChange, opts: { maxRetry: number }) {
  let attempt = 0;
  let base = change.baseVersion;
  let ops = change.ops;

  while (true) {
    try {
      const res = await api.saveChapter({
        change_id: change.changeId,
        base_version: base,
        operations: ops,
      });
      return res; // server_version
    } catch (e) {
      if (isReplay(e)) return e.body;
      if (isLeaseLost(e)) {
        enterReadonly();
        throw e;
      }
      if (!isVersionConflict(e) || attempt >= opts.maxRetry) {
        enterConflict(e);
        throw e;
      }
      attempt++;
      const remote = await api.getChapter();
      const rebased = rebaseOps(ops, change.docAtBase, remote.document);
      if (!rebased.ok) {
        enterConflict(rebased);
        throw e;
      }
      ops = rebased.ops;
      base = remote.version;
      await delay(backoff(attempt));
    }
  }
}
```

---

### 十、测试矩阵

| ID | 场景 | 期望 |
|----|------|------|
| LK-01 | 两保存同 base 并行 | 一成功一冲突；失败者 rebase 后成功或进冲突 UI |
| LK-02 | 同 change_id 重试 | 回放成功，version 不连跳两次 |
| LK-03 | accept 持锁中保存等待 | 保存随后成功或基于新 version 冲突后 rebase |
| LK-04 | 双 accept | 一次 version+1，一次 CONSUMED |
| LK-05 | 反向加锁 | 不出现于代码；死锁注入时回滚 |
| LK-06 | 租约丢失后保存重试 | 停在 readonly，无请求风暴 |
| LK-07 | STALE_BASE accept | 不自动重试成功写错段 |
| LK-08 | 退避上限 | 超过 MAX 进 conflict，WAL 保留 |

---

### 十一、决策摘要（冻结建议）

| 项 | 决策 |
|----|------|
| 正文保存 | 乐观锁 version CAS + 有限变基重试 |
| AI accept | 悲观锁 chapter→task + 消费原子；不自动 version 变基重试 |
| 任务状态 | CAS WHERE status |
| 多标签 | 租约把写者减到 1，降低乐观冲突 |
| 重试上限 | 保存 3～5 次；总预算约 5s |
| 退避 | 指数 + 全抖动 |
| 幂等 | change_id / accept Idempotency-Key / task idempotency_key |
| 死锁 | 固定锁顺序；死锁回滚可对幂等请求重试一次 |

---

### 十二、开放问题

1. **是否对 chapter 保存也加短 FOR UPDATE**：单作者通常不需要；若监控到冲突率升高再开。  
2. **跨设备无租约时的自动合并质量**：仍以三方 UI 为准，不做静默 last-write-wins。  
3. **accept 是否允许「仅 version 冲突但文本匹配」的一次自动重读重试**：可做一次 GET+重试 apply，仍须 expected_text；与「不盲重试」不矛盾。  
4. **PG `SKIP LOCKED` 是否用于任务表**：仅当自建抢任务时；现用 BullMQ 则以队列为准。

---

### 十三、文档同步

- CAS 实现文：锁顺序与 accept 事务指向本文重试边界。  
- 并发 / 竞态文：VERSION_CONFLICT 与保存重试指向本文。  
- 接口契约：统一 409 子码（`VERSION_CONFLICT` / `STALE_BASE` / `TEXT_MISMATCH` / `ALREADY_CONSUMED` / `DEADLOCK_RETRY`）。

