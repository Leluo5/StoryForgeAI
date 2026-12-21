# 写作工作台正文编辑器 M-Ed-2 详细设计（AI 内联）

> 版本：v1.0 · 状态：设计稿（2026-12-16）  
> 项目：StoryForgeAI —— 专业小说 AI 写作软件  
> 类型：产品 / 交互 / 修订对齐 / 任务与预览设计  
> 关联：  
> - [写作工作台正文编辑器优化方案](./写作工作台正文编辑器优化方案.md)  
> - [写作工作台正文编辑器M-Ed-1详细设计](./写作工作台正文编辑器M-Ed-1详细设计.md)  
> - [写作工作台正文编辑器验收用例](./写作工作台正文编辑器验收用例.md)  
> - [全栈 AI 小说写作工作台总设计](../superpowers/specs/2026-11-15-writing-workbench-system-design.md)（§6 修订 · §9 AI 任务）  
> - M3a AI 创作基座技术方案（任务 → 待审修订集）  
> - [子图注入自动化构建流程](./子图注入自动化构建流程.md)、[推荐加入生成与子图注入对接](./推荐加入生成与子图注入对接.md)  
> 权威口径：落地 **M-Ed-2**——选区/插入点发起的 AI 动作在**正文内联预览**，接受/拒绝后仍落入 M2 **待审修订集（`actor_type=ai`）** 语义；**AI 永不直接覆盖正文**。不改变 ProseMirror JSON 唯一正文源与 M3a 任务生命周期。

---

## 〇、问题陈述与设计张力

M3a 已打通：

```text
工具入口 → AITask(queued→running→succeeded) → result_revision_set_id → 修订面板接受/拒绝
```

作者完成一次「润色选区」需：**离开沉浸写作面 → 打开修订页签 → 定位 AI 集 → 接受**。网文场景下，选区级微操频率高，路径过长。

M-Ed-2 要解决的核心不是「再做一个生成 API」，而是：

| 张力 | 选择方向（本设计） |
|------|-------------------|
| 内联预览 vs 修订面板唯一入口 | **双入口同一数据**：内联可接受/拒绝；修订面板仍可处理未决 AI 集 |
| 预览是否写入 `doc` | **不写入**：仅 Decoration / Widget；接受时才走修订应用 |
| 生成中作者继续打字 | **允许**；接受时做 `base_version` / 选区映射校验，过期则提示刷新或转修订面板 |
| 流式打字机效果 | **P1 可选**：先全量候选再预览；流式为增强，不阻断主路径 |
| 多候选 | 单任务最多 **3** 条候选，用户「下一条」切换；不自动连环请求 |
| 与子图注入 | 复用注入预算与 fail-open；内联默认 **轻量窗口**，改写类可升格带注入 |

---

## 一、范围与成功标准

### 1.1 范围内（M-Ed-2）

| # | 能力 | 说明 |
|---|------|------|
| 1 | AI 命令真正 `run` | 续写 / 润色 / 扩写·缩写 / 改写（保持设定） |
| 2 | 任务创建与 SSE | 复用 M3a `AITask` + 进度事件；扩展 `kind` 与 `input_summary` |
| 3 | `InlineAIPreview` | 替换型 / 插入型装饰预览 + 操作条 |
| 4 | 接受 / 拒绝 / 下一条 | 接受 → 修订集 + 应用（或创建后立即 accept）；拒绝丢弃预览 |
| 5 | 划词浮条（可选） | 默认关；开启后暴露高频 AI + 评论 |
| 6 | 过期与冲突 | 生成期间正文变更、版本冲突、只读的完整策略 |
| 7 | 与修订面板一致 | 未在内联处理的 AI 集仍出现在 `revisions` 页签 |

### 1.2 非范围

- 改变「AI 直接写正文」原则  
- 多人实时协同光标  
- 自动连续生成下一选区（防配额与失控）  
- M-Ed-3 装饰虚拟化（预览装饰数量通常为 1 处，不依赖视口虚拟化）  
- 打字机沉浸、目标字数（M-Ed-4）

### 1.3 成功标准

1. 润色选区 → 预览可见 → **拒绝**后正文与发起前一致（含本地 WAL 无脏 AI 写入）。  
2. **接受**后正文变更可审计，对应 `revision_set` 且 `actor_type=ai`；刷新后修订历史可追溯。  
3. 生成中或预览中，`saveState=conflict|restoring` / 只读时不能接受成功。  
4. 同一 `idempotency_key` 不产生第二份有效结果修订集（沿用 M3a）。  
5. 子图注入失败时仍能降级生成（仅选区+章节元信息），并在预览条提示「未带入角色图谱」。  
6. 内联接受与修订面板接受**幂等兼容**（同一 operation 不重复应用）。

---

## 二、动作模型与 kind

### 2.1 用户动作 → 任务 kind

| 菜单 / 命令 id | kind | 语义 | 预览形态 |
|----------------|------|------|----------|
| `ai.continue` | `inline_continue` | 在选区后或插入点后生成续写 | **插入型** |
| `ai.polish` | `inline_polish` | 保持意图，改写选区表述 | **替换型** |
| `ai.expand` | `inline_expand` / `inline_condense` | 扩写或缩写选区 | **替换型** |
| `ai.rewrite` | `inline_rewrite` | 强约束设定一致的改写 | **替换型** |

参数（`input_summary.params`）：

```ts
type InlineAIParams = {
  tone?: 'neutral' | 'web_novel' | 'literary' | 'concise'; // polish
  expandRatio?: 'short' | 'medium' | 'long';              // expand
  /** 是否请求子图注入；rewrite 默认 true，continue/polish 默认 false */
  useGraphInject?: boolean;
  /** 前后文窗口字符数，服务端再夹逼 */
  contextRadius?: number;
};
```

### 2.2 输入摘要（扩展 M3a input_summary）

```ts
type InlineAIInputSummary = {
  work_id: string;
  chapter_id: string;
  base_version: number;
  kind: string;
  /** 发起时的选区（ProseMirror 位置 + 原文快照） */
  selection: {
    from: number;
    to: number;
    text: string;
    empty: boolean;
  };
  /** 前后文纯文本窗口（已截断） */
  prefix?: string;
  suffix?: string;
  params?: InlineAIParams;
  /** 注入元信息（可空） */
  inject?: {
    strategy?: string;
    graph_version?: string | number;
    entry_ids?: string[];
    degraded?: boolean;
    degrade_reason?: string;
  };
};
```

原文快照 `selection.text` 用于：展示、映射失败时的人工对照、审计。

---

## 三、端到端流程

```text
[1] 用户选区 → 右键/浮条/快捷键 → EditorCommand.run(ai.*)
        │
        ▼
[2] 前置校验：canWrite、saveState、选区长度、无进行中的同章 inline 预览
        │
        ▼
[3] 冻结 AnchorSnapshot = { from, to, text, base_version, docFingerprint? }
        │
        ▼
[4] POST 创建 AITask（idempotency_key 含 work/chapter/kind/from/to/base_version/hash(text)）
        │
        ▼
[5] UI → previewState = loading；选区装饰「生成中」
        │
        ▼
[6] SSE / 轮询任务事件 → succeeded 携带 candidates[] 或 result_revision_set_id
        │
        ▼
[7] 客户端构建 InlinePreviewModel（仍不写 doc）
        │
        ▼
[8] 用户：接受 | 拒绝 | 下一条 | （可选）在修订面板打开
        │
   ┌────┴────┐
   ▼         ▼
 拒绝       接受
 清预览     校验映射 → 应用修订 → 清预览
```

### 3.1 与 M3a「先落修订集再面板接受」的对齐策略

存在两种实现档位，**产品语义相同**，推荐 **B 为主、A 兼容**：

| 档位 | 行为 | 优点 | 代价 |
|------|------|------|------|
| **A. 经典** | Worker 成功只写 `revision_set`；内联预览从修订集 operations 反渲染；接受调 M2 accept API | 与现网完全一致 | 内联需能从 op 还原展示文本 |
| **B. 预览优先（推荐）** | Worker 成功返回 `candidates: {id, text}[]`，并**同时**创建 pending `revision_set`（或延迟到首次接受时创建） | 预览文案直接、多候选自然 | 需约定「候选 ↔ operation」映射 |

**推荐落地（B 细化）**：

1. Worker 生成 1～3 条候选纯文本（或轻量 PM JSON 片段，须符合 schema）。  
2. 服务端为每条候选生成对应 replace/insert operations，打包进**一个** `revision_set`，operations 带 `candidate_index`；或每个候选一个 revision_set（不推荐，面板噪音大）。  
3. **默认方案**：单 `revision_set`，`operations` 仅包含**当前展示候选**对应的 op；切换「下一条」时：  
   - 若其它候选尚未物化为 op：客户端只换预览文案，接受时再提交「应用候选 k」；或  
   - 服务端预写全部候选为互斥 op 组，接受时只 accept 选中组、reject 其余。  

为降低复杂度，**M-Ed-2 MVP**：

- 一次任务返回最多 3 候选文本；  
- 内联只预览，**接受时**调用新或扩展端点：  
  `POST /revision-sets/from-inline-accept`  
  body：`task_id`、`candidate_index`、`client_base_version`、`mapped_from`/`mapped_to`（可选重映射后位置）  
- 服务端：校验任务成功且未消费 → 创建 `revision_set`（若尚未创建）→ **立即 accept** 进正文（作者显式接受）→ 返回新 `server_version` 与变更。  
- 等价地：也可「只创建 pending 集 + 自动 accept 当前 op」，审计仍记 actor=ai + 接受者为作者。

**原则**：没有任何路径在用户点「接受」之前把 AI 文本写入权威正文。

---

## 四、InlinePreviewModel 与装饰

### 4.1 模型（前端内存）

```ts
type InlinePreviewModel = {
  taskId: string;
  kind: string;
  anchor: {
    from: number;
    to: number;
    originalText: string;
    baseVersion: number;
  };
  /** 当前映射到最新 doc 的位置；映射失败为 null */
  mapped: { from: number; to: number } | null;
  candidates: Array<{ index: number; text: string }>;
  activeIndex: number;
  status: 'loading' | 'ready' | 'stale' | 'error' | 'applying';
  errorMessage?: string;
  injectDegraded?: boolean;
};
```

### 4.2 装饰策略（不入 doc）

| 形态 | Decoration |
|------|-------------|
| 替换型 | 原选区 `inline` 装饰：半透明删除线/淡化；其后或叠层 widget 展示候选文本（高亮背景） |
| 插入型 | 插入点 `widget`：竖线 + 预览块（候选正文） |
| 生成中 | 选区脉冲或「生成中…」widget，可取消任务 |
| 过期 stale | 预览条警告色 + 「原文已变，接受将尝试重定位」 |

禁止用 `tr.insertText` 做临时预览后依赖 undo，以免污染本地 WAL 与协作版本。

### 4.3 操作条 UI（`InlineAIPreviewBar`）

位置：预览块上方或下方，跟随 `mapped` 坐标，避让视口边缘。

```text
┌─────────────────────────────────────────────────────────┐
│ AI 润色 · 2/3          [未带入图谱]     基于 v12        │
│ [接受]  [拒绝]  [下一条]  [在修订中打开]  [×]            │
└─────────────────────────────────────────────────────────┘
```

- **接受**：主按钮；`applying` 时禁用防双击。  
- **拒绝**：清除预览；若已有 pending revision_set 则 reject 全部或删未消费任务结果（见 §6）。  
- **下一条**：`activeIndex = (i+1) % n`，仅改预览。  
- **在修订中打开**：跳转 `?tab=revisions` 并高亮对应 set（若已物化）。  
- **× / Esc**：同拒绝（可配置为「仅收起条保留幽灵预览」——默认直接拒绝更干净）。

键盘：预览聚焦时 `Enter` 接受、`Backspace`/`Delete` 不删正文而触发拒绝确认（可选）、`Alt+→` 下一条。

---

## 五、上下文组装与注入

### 5.1 文本窗口

| 字段 | 默认 | 上限（服务端夹逼） |
|------|------|-------------------|
| prefix | 选区前 800 字 | 2000 |
| selection | 选区全文 | 单次 6000（超则拒绝任务并提示缩小选区） |
| suffix | 选区后 400 字 | 1000 |

续写（empty 选区）：prefix 取光标前 1200 字，suffix 取后 200 字。

### 5.2 子图注入

| kind | 默认 useGraphInject |
|------|---------------------|
| inline_continue / polish / expand | false（快、省） |
| inline_rewrite | true |

为 true 时调用既有注入流水线（策略 E 默认、预算降级、fail-open）。失败：`inject.degraded=true`，仍生成；预览条展示「未带入角色图谱」。

与推荐 `GenerationExtras`：M-Ed-2 **不强制**菜单「加入 extras」；若用户在推荐确认条已勾选条目，创建任务时可把 `extraEntryIds` 并入 inject（可选增强，接口字段预留）。

### 5.3 Prompt 边界（产品约束）

- 系统侧固定：不得破坏已给设定；输出仅目标片段，不回显全文。  
- 润色：不新增剧情事实。  
- 改写：允许句式调整，人物称谓与设定冲突时偏向输入设定。  
- 输出格式：默认纯文本段落；若含 Markdown，经 schema 白名单清洗再进候选。

---

## 六、接受 / 拒绝 / 过期

### 6.1 映射

发起时保存 `anchor.from/to` 与 `originalText`。接受前：

1. 用 ProseMirror Mapping（若本地有步骤日志）或搜索 `originalText` 在附近窗口重定位。  
2. 成功 → 更新 `mapped`。  
3. 失败 → `status=stale`，接受按钮改为「仍要接受…」二次确认或「打开修订面板」。

### 6.2 接受

```text
client: mapped 有效？ base_version 与 server 关系？
  → POST from-inline-accept { task_id, candidate_index, client_base_version, from, to }
server:
  - 任务 succeeded 且未 consumed
  - 章节行锁；若 client_base_version != 当前 version：
      - 若可自动 rebase operations 则 rebase；否则 409 + code=STALE_BASE
  - 写入 revision_set（ai）并 accept 进正文（或 accept 已有 pending op）
  - 标记 task consumed_at
  - 返回 server_version + 可选 normalize 后的 document 摘要
client:
  - 应用服务端确认的步骤或拉取章节 doc
  - 清 InlinePreviewModel
  - 更新保存状态机
```

首次接受 AI 修订前自动快照规则（总设计 §6.4）**仍然适用**。

### 6.3 拒绝

- 仅清本地预览 + `POST task/:id/dismiss`（可选）避免修订面板残留垃圾。  
- 若成功时已创建 pending revision_set：对全部 op 执行 reject，或硬策略「未接受的 inline 集在 dismiss 时 reject」。  

### 6.4 生成中编辑

| 用户行为 | 系统行为 |
|----------|----------|
| 继续在预览区外打字 | 允许；Mapping 跟踪 anchor |
| 编辑选区原文 | anchor 易 stale；预览条标黄 |
| 切换章节 | 取消预览；任务可继续跑，回来用修订面板处理 |
| 取消任务 | `cancelled`；清 loading |

### 6.5 并发

同章节 **同一时间仅一个** active inline preview。新开 AI 命令时：若已有 ready 预览 → 确认「放弃当前预览？」；若 loading → 确认「取消当前生成？」。

**展开**：分层闸门（L0–L4）、任务 `consumed_at`、同章 inflight **S1**、多标签写权、SSE epoch、竞态矩阵与验收 TC-ED-CC-* 见 [M-Ed-2 并发控制策略](./写作工作台正文编辑器M-Ed-2并发控制策略.md)；竞态时序与裁决见 [M-Ed-2 竞态处理](./写作工作台正文编辑器M-Ed-2竞态处理.md)。

---

## 七、状态机

### 7.1 编辑器级 AI 会话

```text
idle
  │ start
  ▼
loading ──── cancel / fail ──► idle
  │ success
  ▼
ready ◄──► ready (switch candidate)
  │ map失效
  ▼
stale
  │ accept / reject / dismiss
  ▼
applying ── success ──► idle
  │ 409/error
  ▼
ready 或 stale（可重试接受）
```

### 7.2 与菜单状态机关系（M-Ed-1）

`executing`（点 AI 菜单后）→ 关闭菜单 → 进入本会话 `loading`，**不再**停留在菜单的 executing。  
预览期间右键菜单：AI 组显示「生成中…」或「先处理当前预览」。

---

## 八、组件树（相对 M-Ed-1 增量）

```text
ManuscriptEditor
├── ...
├── InlineAISessionController      // 任务创建、SSE、幂等、并发闸
├── InlineAIPreviewLayer           // Decoration 计算
│     └── inlineAIPreviewPlugin    // PM Plugin
├── InlineAIPreviewBar             // 接受/拒绝/下一条
└── SelectionActionBar             // 可选；AI 润色/续写/评论
```

`EditorCommand` 中 `ai.*` 的 `run` 从 toast 占位改为 `InlineAISessionController.start(kind, params)`。

---

## 九、接口契约增量（建议）

> 最终以 `02-技术与架构/接口契约.md` 评审落笔为准；此处为设计意图。

### 9.1 创建任务

`POST /api/v1/works/:workId/ai/tasks`

```json
{
  "kind": "inline_polish",
  "chapter_id": "…",
  "idempotency_key": "…",
  "input": {
    "base_version": 12,
    "selection": { "from": 100, "to": 160, "text": "…", "empty": false },
    "prefix": "…",
    "suffix": "…",
    "params": { "tone": "web_novel", "useGraphInject": false }
  }
}
```

响应：`{ task_id, status: "queued" }`（与 M3a 一致）。

### 9.2 任务成功载荷（事件/详情）

```json
{
  "task_id": "…",
  "status": "succeeded",
  "candidates": [
    { "index": 0, "text": "候选一…" },
    { "index": 1, "text": "候选二…" }
  ],
  "result_revision_set_id": null,
  "inject": { "degraded": false }
}
```

MVP 允许 `result_revision_set_id` 在 accept 前为 null。

### 9.3 内联接受

`POST /api/v1/works/:workId/ai/tasks/:taskId/inline-accept`

```json
{
  "candidate_index": 0,
  "client_base_version": 12,
  "mapped_from": 100,
  "mapped_to": 160
}
```

成功：`{ server_version, revision_set_id, change_id? }`  
失败：`409 STALE_BASE` / `409 ALREADY_CONSUMED` / `422 VALIDATION`。

### 9.4 驳回预览

`POST .../inline-dismiss` → 标记消费为 dismiss，不改正文。

---

## 十、划词浮条（SelectionActionBar）

| 项 | 约定 |
|----|------|
| 默认 | **关闭**（设置 `editor.selectionActionBar=true` 开启） |
| 出现 | 非空选区稳定 ≥150ms；无 open 菜单时 |
| 按钮 | 评论 · 润色 · 续写 · 更多（打开完整右键菜单） |
| 与预览 | 已有 active preview 时隐藏浮条 |

---

## 十一、错误与文案（摘录）

| 场景 | 用户可见 |
|------|----------|
| 选区过长 | 选区过长，请缩短后再试（上限约 x 字） |
| 生成失败 | 生成失败，可重试；正文未改动 |
| 注入降级 | 未带入角色图谱，已按正文上下文生成 |
| 接受 409 | 正文已变化，无法安全套用；可打开修订面板或重新生成 |
| 只读 | 当前为只读，不能使用 AI 改写 |
| 重复提交 | 沿用已有结果（幂等命中） |

---

## 十二、安全与合规

- 候选与 prompt 日志：不落其它作品数据；审计不存全文可配置摘要。  
- XSS：候选经 schema 再入预览 DOM（text 为主，避免 raw HTML）。  
- 权限：与章节写权一致；无写权不可创建 inline 任务。

---

## 十三、测试要点（扩展验收）

| ID | 要点 |
|----|------|
| TC-ED-AI-01 | 润色 → 接受 → 正文变更且有 ai 修订审计 |
| TC-ED-AI-02 | 润色 → 拒绝 → 正文不变 |
| TC-ED-AI-03 | conflict 不可发起 |
| TC-ED-AI-04 | 生成中编辑原文 → stale → 接受 409 或成功 rebase（实现选一并测） |
| TC-ED-AI-05 | 下一条切换候选后接受的是当前展示条 |
| TC-ED-AI-06 | 幂等键重复创建不双重结果 |
| TC-ED-AI-07 | dismiss 后修订面板无悬挂可误接受的脏集（或明确可 reject） |
| TC-ED-AI-08 | rewrite 注入失败仍出候选且提示 degraded |

---

## 十四、实现切片内任务建议

| 序号 | 任务 |
|------|------|
| T1 | kind + input_summary 扩展与 Zod 契约 |
| T2 | Worker 生成 candidates（先单候选，再多候选） |
| T3 | SSE 载荷与前端 InlineAISessionController |
| T4 | PreviewLayer 装饰 + PreviewBar |
| T5 | inline-accept / dismiss API 与修订 accept 复用 |
| T6 | 映射与 STALE_BASE |
| T7 | 命令 run 接线、并发闸、浮条开关 |
| T8 | E2E：接受/拒绝/过期/幂等 |

---

## 十五、开放问题（需产品拍板）

1. **接受是否跳过「pending 可见」阶段**：MVP 推荐「接受 = 创建并应用」，修订历史仍可查；若合规要求「必须先出现在修订列表再点接受」，则改档位 A。  
2. **流式预览**：是否 M-Ed-2.1；牵涉半成品候选与取消语义。  
3. **多候选计费**：按任务还是按候选条数；影响是否默认 n=1。  
4. **Markdown 模式**：预览以纯文本还是 MD 源；建议预览纯文本，接受时按当前 mode 走 schema。  

---

## 十六、文档同步

- 总方案切片表「M-Ed-2 详细设计」列指向本文。  
- 验收用例 AI-01+ 以本文为准细化。  
- 接口契约评审通过后补 § AI inline 小节。  
- M-Ed-1 中 AI 占位 `run` 实现替换为本文 Controller，去掉「即将推出」toast。
