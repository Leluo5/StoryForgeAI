# 写作工作台正文编辑器 M-Ed-2 竞态处理

> 版本：v1.0 · 状态：设计稿（2026-12-16）  
> 项目：StoryForgeAI —— 专业小说 AI 写作软件  
> 类型：竞态分析 / 时序裁决 / 一致性设计  
> 关联：  
> - [写作工作台正文编辑器M-Ed-2并发控制策略](./写作工作台正文编辑器M-Ed-2并发控制策略.md)（闸门与不变量）  
> - [写作工作台正文编辑器M-Ed-2详细设计](./写作工作台正文编辑器M-Ed-2详细设计.md)  
> - [写作工作台正文编辑器验收用例](./写作工作台正文编辑器验收用例.md)  
> - M3a AI 创作基座（任务幂等与状态机）  
> 权威口径：本文在并发策略专文的 R1–R13 矩阵之上，按**竞态族**展开时序、检测谓词、裁决算法与用户可见结果。实现与测试应以本文序列为准；与并发专文冲突时以**更严的一方**为准并回写修订。

---

## 〇、竞态是什么（在本系统里）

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

## 一、竞态族总览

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

## 二、族 A — 意图重复（双击 / 重试）

### A1 双击「润色」（R1）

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

### A2 网络重试同 key（R10）

```text
t0  POST create K1 → 超时（服务端已提交）
t1  客户端重试 POST create K1
```

**裁决**：`ON CONFLICT idempotency_key` 返回已有任务行；若 `queued|running|succeeded` 均视为成功附着，**禁止**再 `queue.add`。

**注意**：若第一笔仍在事务未提交时第二笔插入，依赖 UNIQUE 约束让一笔失败并转为读已有行；实现须 catch unique violation 后 SELECT。

---

## 三、族 B — 会话更替与迟到事件

### B1 loading 中开启另一 AI 动作（R2）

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

### B2 dispose 后 succeeded 迟到（R7 / TC-ED-CC-08）

```text
t0  ready task=T1
t1  用户切章 → dispose → session=null，未 cancel
t2  SSE T1 succeeded（或重连 snapshot）
```

**裁决**：无 session 且当前 `chapterId` 不匹配 → 忽略装饰；可写「章级未读 AI 结果」轻量标记（P2）。

**禁止**：在错误章节重建预览条。

### B3 applying 中收到 failed/cancelled

```text
t0  accept 发出 → status=applying
t1  迟到的 failed 事件（错误重放）
```

**裁决**：`status===applying` 时非 accept-ack 事件只记日志，**不**把状态打回 error（避免「已成功写入却显示失败」）。accept 的 HTTP 响应才是收敛源。

---

## 四、族 C — 消费竞争（谁先 accept / dismiss）

### C1 连点接受（R3 / TC-ED-CC-03）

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

### C2 内联 accept × 修订面板 accept（R4 / TC-ED-CC-04）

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

### C3 dismiss × accept

```text
t0  ready
t1  用户点拒绝 → POST dismiss
t2  同时（误触）accept → POST accept
```

**裁决**：行锁下谁先更新 `consumed_at` 谁赢。

- dismiss 先：accept → 409 ALREADY_CONSUMED（action=dismiss），正文不变；  
- accept 先：dismiss → 409，正文已变；客户端 dismiss 409 时若 action=accept 则拉取正文对齐。

### C4 accept 成功但响应丢失 + 用户再点

与 C1 类似；依赖 **accept 幂等键回放**：已 consumed+accept 时返回 **200 + 同一 server_version 摘要**，而非 409（可选策略）。

| 策略 | 行为 | 选用 |
|------|------|------|
| 严格 409 | 客户端需 GET 自愈 | 简单 |
| **回放 200（推荐）** | 重试友好 | 与创建任务幂等体验一致 |

---

## 五、族 D — 文档漂移（生成中编辑与版本）

### D1 选区前插入（R5）

```text
t0  anchor [100,160) text="青云剑"
t1  用户在 pos=50 插入 10 字
t2  Mapping: [100,160) → [110,170)
t3  窗口文本仍为「青云剑」→ mapped 有效，可不标 stale
```

**检测**：`doc.textBetween(mapped.from, mapped.to) === originalText`（规范化规则固定：是否折叠空白在实现中写死一种）。

### D2 选区内容被改（R6）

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

### D3 版本前进但文本仍匹配（R12）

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

### D4 本地 WAL 未冲刷就 accept

```text
t0  本地已输入未同步，client 以为 version=12，server=11
t1  accept
```

**裁决**：accept 前 `await flushPending()` 超时则提示「请等待同步」；强行 accept 时以 server 为准，可能 TEXT_MISMATCH。

---

## 六、族 E — 写权迁移

### E1 只读标签发起（R8）

仅 UI 不够：服务端 create / accept 均校验「请求者持有该章写权租约或等价权限」。

### E2 接管写权（R9）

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

## 七、族 F — Worker 与队列重复

### F1 重复 succeeded 回调（R13）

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

### F2 取消与完成交叉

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

**SQL / 事务级实现**（双轴 CAS、锁顺序、事件序、反模式）见 [M-Ed-2 状态机 CAS 实现](./写作工作台正文编辑器M-Ed-2状态机CAS实现.md)。

---

## 八、统一裁决表（实现速查）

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

## 九、关键不变量（测试可证伪）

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

## 十、推荐实现顺序（竞态硬化）

1. **同步 starting 闸 + session 单例**（消灭双击双 session）  
2. **idempotency_key UNIQUE + 完成路径 CAS**（消灭双任务双结果）  
3. **consumed 行锁 + accept/dismiss 统一入口**（消灭双写正文）  
4. **SSE taskId+epoch 过滤**（消灭幽灵预览）  
5. **expected_text + mapped 校验**（消灭写错段）  
6. **lease_token 上 accept**（消灭只读写入）  
7. 再补 rebase / 回放 200 等体验项  

---

## 十一、与并发专文、验收的关系

| 文档 | 职责 |
|------|------|
| 并发控制策略 | 闸门分层、S1、字段、原则 |
| **本文** | 竞态时序、检测谓词、裁决与不变量 |
| 验收用例 TC-ED-CC-* / AI-04+ | 可自动化与手测条目 |

建议在 M-Ed-2 编码中为 I2 增加 API 级并发测试（两 HTTP 客户端并行 accept）。

---

## 十二、开放问题

1. **accept 幂等失败用 409 还是回放 200**：推荐回放 200，需在接口契约写明。  
2. **TEXT_MISMATCH 是否允许「强制替换」高级选项**：默认关闭，避免误伤。  
3. **未消费 succeeded 是否在修订列表统一展示**：影响 C2 发现性，不影响不变量。  
4. **跨设备同用户 S1**：同章另一设备 409 是否展示「其他设备正在生成」——需要 task 列表读权限。

---

## 十三、文档同步

- 并发专文 §四 矩阵指向本文展开。  
- M-Ed-2 详细设计 §6.5 可并列链接本文。  
- 接口契约补充：`TEXT_MISMATCH`、`lease_token`、accept 回放语义。
