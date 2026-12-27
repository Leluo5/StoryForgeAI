# 编辑器 / 工作台 · 卷 ED2 · M-Ed-2 设计

> 版本：v1.0 · 状态：**N2 合并卷**（2026-12-27 补建；源内容 2026-12-21）
> 簇：写作工作台正文编辑器
> 源分册：M-Ed-2 详细设计 · AI 内联接口与时序
> 门户：[编辑器与工作台-卷册门户](./编辑器与工作台-卷册门户.md)
> 说明：N2 当时漏写本卷文件，stubs 已指向本路径；2026-12-27 自 `_archive/editor-cluster/2026-12-21-n2-ED2/` 重建。并发/CAS/竞态见 [卷 ED3](./编辑器-卷ED3-并发与锁.md)。

---

## 卷册导读

| 部 | 锚点 | 原文件 |
|----|------|--------|
| 第一部 详细设计 | [#part-ed2-design](#part-ed2-design) | 写作工作台正文编辑器M-Ed-2详细设计.md |
| 第二部 接口与时序 | [#part-ed2-api](#part-ed2-api) | 写作工作台M-Ed-2-AI内联接口与时序.md |

---

## 第一部　详细设计 {#part-ed2-design}

> 源分册：`写作工作台正文编辑器M-Ed-2详细设计.md`（N2；快照 `_archive/editor-cluster/2026-12-21-n2-ED2/`）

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

---

## 第二部　接口与时序 {#part-ed2-api}

> 源分册：`写作工作台M-Ed-2-AI内联接口与时序.md`（N2；快照同上）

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
