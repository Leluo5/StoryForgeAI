# 工作台壳层 · 卷 UI4 · 批注与锚定探讨

> 版本：v1.0 · 状态：**N2 合并卷**（2026-12-21）· **探讨稿性质**  
> 簇：工作台壳层 / 导航与面板  
> 源分册：正文多类型批注与长期锚定探讨  
> 与 [编辑器簇](./编辑器与工作台-卷册门户.md) 交界：落地时以 M-Ed 实现与本探讨结论对齐  
> 门户：[工作台壳层-卷册门户](./工作台壳层-卷册门户.md)

---

## 卷册导读

| 部 | 锚点 | 原文件 |
|----|------|--------|
| 第一部 批注与锚定 | [#part-ui4-anno](#part-ui4-anno) | 正文多类型批注与长期锚定探讨.md |


---

## 第一部　正文多类型批注与长期锚定探讨 {#part-ui4-anno}

> 源分册：`正文多类型批注与长期锚定探讨.md`（N2；快照 `_archive/workbench-ui-cluster/2026-12-21-n2-UI4/`）

### 一、结论先行

| # | 问题 | 结论 |
| --- | --- | --- |
| 1 | 正文能否做多类型批注 | 能，但应限定为「统一读模型 + 统一呈现层」，不是统一写入模型 |
| 2 | 是否建一张批注大表 | 不建议。存储仍分域；统一的是契约、状态语义、读取与呈现 |
| 3 | 剧情节点能否以批注长期固定 | 只固定「落点/引用」，节点主数据仍在剧情树；不能把节点搬进批注 |
| 4 | 知识库能否以批注长期固定 | 先区分「收录」与「正文引用」；只有引用适合做正文锚点，收录是作品级关系 |
| 5 | 长期固定靠什么 | 段落 `pid` + 摘录快照 + 失效状态 + 修复/审计流程，四者缺一不可 |
| 6 | 当前最大缺口 | 没有统一读取；评论失联未自动更新；除角色标记外，正文内没有批注呈现 |
| 7 | 最大风险 | 单一批注大表导致单一事实来源破裂；每条批注都建 widget 导致装饰爆炸；ACL 在客户端过滤导致越权 |
| 8 | 建议第一步 | 先做只读聚合 + 段落边注点 + 当前段落上下文轨，不建新表；同步补锚点校验与端到端用例 |

一句话结论：**批注是正文上的「书签与便签」，不是「书页」；长期固定的是落点与引用，不是实体本身。**

---

### 二、问题与现状

#### 2.1 用户会在哪里撞墙

1. 写到第 30 章，想知道「这一段对应剧情树里哪个节点」，只能切到剧情页签凭记忆找。
2. 想确认「这段用了哪条设定」，知识库只显示「本书收录了这条」，不显示「正文哪一段用了它」。
3. 伏笔埋在哪一段、有没有回收，台账与正文是两张皮，改稿时无法就地看见。
4. 评论只活在右栏；正文里看不到哪一句被评过，删改时容易漏掉未决评论。
5. 删段、并段、AI 重写之后，已有锚点是否失效没有提示；往往打开节点详情才发现。
6. 希望「这一段的节点 / 角色 / 知识」常驻眼前，但不想每一段都挂一排图标。

#### 2.2 现有「类批注」能力盘点

| 能力 | 存储 | 定位口径 | 生命周期 | 正文呈现 | 主数据归属 |
| --- | --- | --- | --- | --- | --- |
| 评论（M2） | `comment_threads.anchor` JSONB | 选区偏移 `start/end` + 原文 + 前后文 + 章节版本 | `attached` / `orphaned`，另有 `open` / `resolved` / `reopened` | 侧栏列表；正文无持久化装饰 | `comment_threads` |
| 待办（M2） | `todos` | 章节 / 评论 / 修订，无文本位置 | `open` / `in_progress` / `done` / `cancelled` | 右栏 | `todos` |
| 修订（M2） | `revision_sets` / operations | 文档操作 | `pending` / `accepted` / `rejected` | 修订预览 | `revision_sets` |
| 角色归档锚点（M3c-2） | `character_text_anchors` | 段落 `pid` | `active` / `dismissed` / `invalid`，含 `excerpt_hash` 漂移判定 | `roleMarks` 行内标记 | `character_text_anchors` |
| 剧情节点锚点（M3c-4） | `plot_node_text_anchors` | 段落 `pid` | `active` / `invalid` | 未实现，设计稿列 P2 | `plot_node_text_anchors` |
| 伏笔事件（§2.8） | `plot_foreshadow_events` | 章节 + 可选 `pid` | 只追加，状态由事件推导 | 无 | `plot_foreshadows` |
| 一致性发现（§2.10） | `consistency_findings` | 章节 / 实体 | `open` / `ignored` / `fixed` | 无 | `consistency_runs` |
| 草稿来源（§2.12） | `chapter_draft_origins` | 段落 `pid` | `superseded_at` 标识当前来源 | 段落来源小标 | 同表 |
| 知识库收录 | `knowledge_work_refs`（旧文档写作 `work_knowledge_ref`） | 作品 + 条目，无文本位置 | 引用计数 | 无 | `knowledge_entries` |
| 章末钩子 / 读者反馈 / 信息差 | 各自表 | 章节 / 章节区间 | 各自状态机 | 无 | 各自表 |

三个观察：

- **定位口径可以归为四类**：选区偏移（评论）、文档操作（修订）、段落 `pid`（角色、剧情、伏笔、草稿来源）、章节或实体（待办、一致性、知识收录、钩子）。
- **状态词有五套以上**：`attached/orphaned`、`active/invalid/dismissed`、`open/resolved/reopened`、`planted/paid_off`、`open/ignored/fixed`。用户看到的是同一个「这条还在不在」，却要理解多套词。
- **正文呈现只有一种**：`roleMarks`。评论、剧情锚点、知识引用都没有进入正文的持久呈现。

#### 2.3 三个概念先分开

| 概念 | 定义 | 是否持久 | 例子 |
| --- | --- | --- | --- |
| 正文锚点（Text Anchor） | 从业务对象指向正文某处的稳定指针，只存位置与摘录，不存实体正文 | 是 | `paragraph_pid` + `excerpt` |
| 批注（Annotation） | 锚点 + 呈现 + 来源引用的**视图**，让用户知道「这里有一条什么」 | 否（由锚点与实体聚合，不单独落库） | 评论、剧情落点、知识引用 |
| 业务实体（Entity） | 拥有自己的生命周期、版本、权限与导出规则的真实数据 | 是 | 评论线程、剧情节点、知识条目 |

```text
业务实体（真相）
  ├─ comment_threads / plot_nodes / knowledge_entries / plot_foreshadows ...
  │        ▲ 通过 source_id 引用
  │        │
批注视图（读模型）
  └─ AnnotationRef = anchor + source 摘要 + state + 呈现提示
           ▲
           │ 由前端解析为 ProseMirror 位置
正文锚点（位置）
  └─ paragraph_pid / 选区偏移 / 章节
```

**「批注化」的准确含义**：给实体增加一个正文锚点与统一呈现，让它在写作现场可见、可跳、可解释；**不是把实体搬进批注**。

按语义再分三类，避免「多类型」变成无边界扩张：

| 语义 | 例子 | 特点 | 主数据 |
| --- | --- | --- | --- |
| 内容型批注 | 评论、待办、作者备注 | 用户写下的内容，锚点是它的位置 | `comment_threads` / `todos` / `author_notes` |
| 关系型批注 | 剧情落点、角色出现、知识引用、伏笔 | 指向一个业务实体，批注本身不复制实体内容 | 各领域表 |
| 状态型批注 | 一致性警告、草稿来源 | 由规则或流程生成，只读，可重算 | `consistency_findings` / `chapter_draft_origins` |

本文讨论的重点是**关系型批注**；内容型与状态型只在「统一呈现」层面纳入，不改变它们的存储与生命周期。内容型里，待办默认不进正文边注，仍以任务面板为主；评论与作者备注才是正文可见的内容型批注。

术语决定（2026-12-02）：总称统一用「批注（Annotation）」，文档、契约与接口命名统一用 `annotation`。现有选区菜单的「注释」组是历史命名，是否同步改为「批注」由 UI 评审决定；动作名「添加评论 / 添加待办」不变。

#### 2.4 代码与设计的现状证据

- 正文内目前只有角色标记是持久批注装饰（AI 预览属临时装饰，不计）：`role-marks.ts` 用 `Decoration.node` 与 `Decoration.widget` 渲染 `roleMarks`，不写入 `doc`；评论面板 `comment-panel.tsx` 只读侧栏数据，编辑器里没有评论 `Decoration`。
- `comment.service.ts` 原 `relocateAnchor()`（按 `flattenText` 字符偏移写回 `start/end`）已删除：它与评论锚点的 ProseMirror 文档坐标不一致。P1-12 改为 `revision/comment-anchor.ts` 的 `resolveCommentAnchor()`——按 `textBetween(0, size, '\n', '\n')` 口径重建「纯文本 + 每字符文档位置」索引，命中原文后映射回文档位置；找不到标 `orphaned` 并记录原因/时间。触发面已接章节保存、接受 AI 候选、全书替换（逐章保存）与章节合并删除来源章，见 §5.6。
- 双模式往返的 `pid` 有两段逻辑：`markdownToDocument()` 只做 `ensurePids()`，会重新分配；`replaceDocumentOperations()` 用 `preservePids()` 按内容签名复用未改段落的 `pid`。因此「切 Markdown 再切回后锚点是否仍有效」不能只靠单测推断，需要端到端用例验证。
- 既有设计明确拒绝合并锚点表：[剧情节点与正文段落关联设计 §3.2](./剧情-卷P2-结构与正文关联.md#part-p2-nodes) 写明「不复用 `character_text_anchors`，两者语义不同、生命周期不同、唯一键不同；合表会让两类查询互相污染」。
- ADR-0003 明确 `pid` 只作排版身份、不含业务语义，业务元数据不得混入正文 JSON。这条边界是本文所有方案的前提。

---

### 三、多类型批注：能做什么，不能做什么

#### 3.1 值得统一的四件事

| 统一项 | 价值 | 不统一的部分 |
| --- | --- | --- |
| 读取 | 一次请求拿到本章全部批注，边注、面板、计数同源 | 各领域仍用自己的写接口 |
| 状态语义 | 用户只需理解「有效 / 已失效 / 已解除 / 来源已删除 / 当前分支不可见」 | 各领域表仍保留自己的状态列 |
| 呈现 | 一套行内标记、段落边注点、上下文轨 | 详情仍回各领域面板 |
| AI 上下文 | 「本章有哪些落点、引用、未回收伏笔」可一次取齐 | AI 不直接写锚点，只读或产建议 |

#### 3.2 不能统一的四件事

| 不做 | 理由 |
| --- | --- |
| 单表存所有批注的 `payload` | 会把剧情节点、知识条目复制进批注，破坏单一事实来源；版本、导出、AI 注入、权限都依赖实体原表 |
| 统一写接口 | 各实体的校验、幂等键、权限、事件与事务边界不同；统一写会变成巨大的 `switch (kind)` |
| 统一生命周期实现 | 角色锚点由归档扫描驱动，剧情锚点靠惰性校验，评论靠文本重定位，知识引用靠引用计数；强行统一会制造空转字段 |
| 统一权限 | 评论面向未来协作者，剧情与知识目前仅作者；在读取层按类型过滤，而不是合并成一套 ACL |

#### 3.3 五种承载方案

| 方案 | 做法 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| A 单一批注表 | `annotations(kind, payload jsonb, anchor)` 装下全部类型 | 一次查询、一个生命周期 | 复制实体、无法 join、版本/导出/AI/权限全部要另做；迁移既有锚点表与评论锚点 | 不采纳 |
| B 统一锚点表 | `text_anchors(kind, source_id, anchor)` 作主存储，各领域不再存锚点 | 锚点生命周期统一、索引统一 | 各领域要改写入路径；kind 级约束难表达；仍要 join 实体；与既有「不合表」结论冲突 | 不作主存储；可作投影索引 |
| C 分域存储 + 统一读 | 各领域保留自己的表，新增一个只读聚合服务与统一契约 | 零迁移、尊重 SSOT、各领域生命周期不变 | 需要 N 路聚合、状态归一化、部分失败处理 | **P0 推荐** |
| D C + 投影索引 | 在 C 之上加 `annotation_index`，由领域写入同步维护 | 跨章查询、排序、计数更快 | 双写一致性、outbox、补偿；新增维护面 | 规模触发后再做 |
| E 正文内 marks | 用 ProseMirror mark 存批注 id，随文档走 | 位置自动跟随编辑，复制粘贴天然携带 | 违反 ADR-0003；污染 `content_hash` 与版本快照；导出/导入/跨作品/权限全部失控；AI 整篇替换会丢 | 明确不采纳 |

**选 C 的理由**：用户真正要的是「一个入口看见所有批注」，这是读取与呈现问题，不是存储问题。统一存储会把四套已经跑通的领域生命周期重新捏一遍，收益小、回归面大。

#### 3.4 为什么「不合表」不是保守，而是必要

- 唯一键不同：角色锚点是 `(work, character, chapter, pid)`；剧情锚点是 `(node, chapter, pid)`；评论按线程存储，没有段落唯一键；知识引用会是 `(entry, chapter, pid)`。合成一张表后，唯一约束只能退化为「应用层按 kind 判断」。
- 失效原因不同：角色锚点有 `text_changed`（文字漂移但段落还在），剧情锚点把「文字改写」视为特性而非失效，评论只认 `orphaned`，知识引用还多一个「条目已删除」。这些语义放进同一列会互相污染。
- 删除策略不同：剧情节点删除目前是 `ON DELETE CASCADE`；知识条目删除受作品引用计数约束；评论不随段落删除而删除；角色恢复只改状态、不动正文。统一表只能选一种，其他类型被迫妥协。
- 查询模式不同：正文边注需要「按章取全部」；角色归档需要「按角色批量失效」；知识库需要「按条目统计引用」。这些索引诉求并不一致。

---

### 四、推荐架构：统一契约、分域存储、统一读模型

#### 4.1 分层

```text
① 业务实体层   comment_threads / plot_nodes / knowledge_entries / plot_foreshadows ...
② 锚点存储层   comment anchor(jsonb) / character_text_anchors / plot_node_text_anchors
                / knowledge_text_citations（建议新增） / author_notes（可选）
③ 统一契约层   AnnotationRef：统一 kind、anchor、state、source、priority、form
④ 聚合读取层   ChapterAnnotationService：按章 fan-out、权限过滤、部分失败降级
⑤ 呈现层       行内标记 / 段落边注点 / 当前段落上下文轨 / 统一批注面板
```

第 ③ 层是本文的核心新增；第 ④ 层只读，不承担写入。

#### 4.2 统一批注契约

```ts
// 建议放在 packages/contracts/src/annotation.ts，前后端共享；仅示意字段，落地时以 Zod 契约为准。
type AnnotationKind =
  | 'comment'
  | 'character_mark'
  | 'plot_anchor'
  | 'foreshadow'
  | 'knowledge_citation'
  | 'consistency'
  | 'author_note';

type AnnotationAnchor =
  // 段落锚：角色、剧情节点、伏笔、知识引用、作者备注
  | { type: 'paragraph'; pid: string; excerpt: string }
  // 区间锚：评论等选区型批注；offsetBase='paragraph' 时 start_pid 必填，跨段时 end_pid 必填
  | { type: 'range'; offsetBase: 'doc' | 'paragraph';
      start_pid?: string | null; end_pid?: string | null;
      start: number; end: number; quote: string; before: string; after: string; version: number }
  // 章节锚：钩子、读者反馈等章级对象，不进正文边注，只给面板用
  | { type: 'chapter'; excerpt?: string };

type AnnotationState =
  | 'active'          // 位置与来源都有效
  | 'invalid'         // 位置失效（段落 pid 不存在）
  | 'orphaned'        // 选区型批注原文丢失、无法重定位
  | 'detached'        // 用户主动解除，保留记录
  | 'source_missing'  // 来源实体已删除，仅剩快照
  | 'hidden';         // 位置有效但当前分支/视图不可见，不是失效

interface AnnotationRef {
  id: string;
  kind: AnnotationKind;
  chapter_id: string;
  anchor: AnnotationAnchor;
  source: {
    type: 'comment_thread' | 'character' | 'plot_node' | 'knowledge_entry' | 'foreshadow' | 'finding' | 'note';
    id: string;
    label: string;        // 实时标题；来源已删除时用快照
    status: string;       // 业务状态原样返回，如 resolved / paid_off / ignored
    jump: { surface: string; id: string };
  };
  state: AnnotationState;
  stale: boolean;         // 段落文字已变化的提示；可与 invalid 组合，不单独作为状态
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  form: 'inline' | 'gutter' | 'rail';
  updated_at: string;
}
```

四条关键约定：

1. **`state` 是展示投影，不是新存储列**。它由各领域的原状态 + 位置校验结果推导，不要求在领域表加同名列。
2. **`source.status` 与 `state` 分开**。评论「已解决」、伏笔「已回收」、一致性发现「已忽略」是业务状态；锚点「失效」是位置状态。两者不能混成一个字段，否则「已解决的评论」和「失联的评论」会互相覆盖。
3. **区间锚点的偏移语义**：存量评论与未取到 `pid` 的评论用 `offsetBase='doc'`，沿用 M2 的文档级偏移；新评论优先用 `offsetBase='paragraph'` 的段内相对偏移，避免前文增删导致整体漂移。
4. **跨段选区**：单段是 `start_pid == end_pid` 的特例；跨段时 `start_pid` 与 `end_pid` 分别锚定起止段，`start/end` 是各自段内的相对偏移。覆盖的中间段不落库，读取时按当前文档推导；中间段被删除只标 `stale`，起止段任一缺失才判 `orphaned`。评论仍是一条线程，不拆成 N 条。

领域状态到统一状态的映射建议：

| 领域 | 原状态 | 统一 `state` | 说明 |
| --- | --- | --- | --- |
| 评论 | `attached` | `active` | 正常 |
| 评论 | `orphaned` | `orphaned` | 原文丢失；不删除 |
| 角色锚点 | `active` | `active` | 正常 |
| 角色锚点 | `dismissed` | `detached` | 用户剔除误报，链接不再展示 |
| 角色锚点 | `invalid` + `pid_missing` | `invalid` | 段落不存在 |
| 角色锚点 | `invalid` + `text_changed` | `invalid` + `stale=true` | 段落还在但文字漂移；属于「软失效」，原文恢复后可重新校验 |
| 角色锚点 | `invalid` + `character_restored` | `detached` | 角色已恢复，归档标记不再需要 |
| 剧情锚点 | `active` | `active` | 正常 |
| 剧情锚点 | `invalid` + `paragraph_missing` | `invalid` | 段落不存在 |
| 剧情锚点 | `invalid` + `manual_detach` | `detached` | 用户解除 |
| 剧情锚点 | 节点不在当前分支 | `hidden` | 不是失效，切回分支可恢复 |
| 伏笔事件 | 事件存在 | `active` | 章被删除时 `source_missing`，标题快照可读 |
| 知识引用 | `active` | `active` | 正常 |
| 知识引用 | 条目已删除 | `source_missing` | 保留标题快照，不删引用 |
| 一致性 | `open` | `active` | 检查结果，可重算 |
| 一致性 | `ignored` | `detached` | 用户忽略 |
| 一致性 | `fixed` | `detached` + `source.status=fixed` | 已修复，不再展示；由面板按业务状态过滤 |
| 作者备注 | `active` | `active` | 段落缺失时 `invalid` |

#### 4.3 读取接口

```text
GET /api/v1/works/:workId/chapters/:chapterId/annotations
  ?kinds=comment,plot_anchor,knowledge_citation
  &state=active,invalid
  &includeResolved=false
```

```json
{
  "chapter_id": "uuid",
  "chapter_version": 7,
  "partial": false,
  "truncated": false,
  "annotations": [
    {
      "id": "anchor-uuid",
      "kind": "plot_anchor",
      "anchor": { "type": "paragraph", "pid": "uuid", "excerpt": "林远推门而入，雪落满肩。" },
      "source": {
        "type": "plot_node", "id": "node-uuid", "label": "夜访",
        "status": "active", "jump": { "surface": "plot", "id": "node-uuid" }
      },
      "state": "active", "stale": false,
      "priority": "P2", "form": "gutter",
      "updated_at": "2026-12-02T10:00:00Z"
    }
  ]
}
```

读取规则：

| # | 规则 | 理由 |
| --- | --- | --- |
| 1 | 只读，不提供 `POST /annotations` | 写入必须回领域接口，保留各自校验与事务 |
| 2 | 每次只取当前章 | 跨章列表走各领域自己的分页接口，不做全作品聚合 |
| 3 | 服务端按类型过滤可见性 | 协作者可能只被允许看评论，不能把剧情/知识锚点返回给前端再隐藏 |
| 4 | 部分失败返回 200 + `partial=true` | 某一个领域查询失败不应让整个边注消失 |
| 5 | 服务端不解析 ProseMirror 位置 | 偏移锚点的位置解析在前端用当前 `doc` 完成，避免服务端重复实现排版 |
| 6 | 前端解析后计算段落计数 | 边注点是「每段一个」，计数在客户端聚合，服务端不维护重复索引 |
| 7 | 单章上限 1000 条，超出截断并给计数 | 防止异常数据拖垮面板与网络 |
| 8 | 按 `chapter_version` 缓存，锚点写入后按章失效 | 章节未变时无需重复 fan-out；新增/解除锚点也要让缓存失效 |

#### 4.4 写入路径

| 类型 | 写入口 | 事务归属 | 说明 |
| --- | --- | --- | --- |
| 评论 | `POST /works/:workId/chapters/:chapterId/comments` | `comment_threads` | 已有 |
| 角色标记 | 归档扫描 / 剔除接口 | `character_text_anchors` | 已有 |
| 剧情落点 | `POST /works/:workId/plot-tree/nodes/:nodeId/text-anchors` | `plot_node_text_anchors` | 设计已定，未编码 |
| 伏笔事件 | `POST /works/:workId/foreshadows/:id/events` | `plot_foreshadow_events` | 设计已定 |
| 知识引用 | `POST /works/:workId/knowledge-citations` | `knowledge_text_citations` | 本文建议新增 |
| 一致性 | 检查任务写 findings | `consistency_findings` | 已有设计 |
| 作者备注 | `POST /works/:workId/notes` | `author_notes` | 可选，P3 |

**明确不提供** `POST /works/:workId/annotations`。统一写接口会迫使所有类型共享一套校验与幂等语义，最终变成按 `kind` 分支的巨型服务。

#### 4.5 可选的投影索引

只有在聚合读取的 P95 超过 100ms，或单章锚点超过 2000 条时才考虑：

```sql
CREATE TABLE annotation_index (
  id            uuid PRIMARY KEY,
  work_id       uuid NOT NULL,
  chapter_id    uuid NOT NULL,
  paragraph_pid varchar(36) NOT NULL,
  kind          varchar(24) NOT NULL,
  source_id     uuid NOT NULL,
  state         varchar(16) NOT NULL,
  priority      char(2) NOT NULL,
  updated_at    timestamptz NOT NULL
);

CREATE INDEX idx_annotation_index_chapter ON annotation_index (chapter_id, paragraph_pid);
CREATE INDEX idx_annotation_index_source  ON annotation_index (kind, source_id);
```

维护方式二选一：领域写入同事务写索引，或 outbox 异步投影。前者简单但耦合，后者一致性好但要多一套补偿。**不作为 P0**，避免为了一个尚未验证的性能问题先引入双写。

---

### 五、长期固定：三个保证与一个状态机

#### 5.1 三个保证

| 保证 | 含义 | 机制 | 失败表现 |
| --- | --- | --- | --- |
| 位置可重定位 | 正常改稿后仍能找到原段落 | 段落 `pid`；选区锚点用原文 + 前后文重定位 | 删段、并段、整篇重写后丢失 |
| 引用可解释 | 来源改名或删除后，用户仍知道这里曾有什么 | `excerpt` + `source_label_snapshot` + `source_missing` | 只显示「已删除」，没有可读线索 |
| 失效可修复 | 失效不是终点，用户能重挂或解除 | 失效状态 + 重挂/解除接口 + 审计事件 | 数据变脏，用户只能删批注重建 |

「长期固定」不等于「永不失效」。真正要保证的是：**失效可见、原因可读、处置可做、历史可查**。

#### 5.2 状态机

```text
active
  ├─ 段落缺失 / 原文丢失 ──▶ invalid / orphaned ──重挂或 pid 恢复──▶ active
  ├─ 用户解除 ────────────▶ detached ──────────恢复──────────────▶ active
  ├─ 来源实体删除（墓碑型）──▶ source_missing
  └─ 分支 / 视图不可见 ────▶ hidden ────────────切回──────────────▶ active
```

| 状态 | 触发 | 用户看到 | 可执行动作 |
| --- | --- | --- | --- |
| `active` | 位置与来源都有效 | 正常标记/边注 | 跳转、解除 |
| `invalid` | `pid` 不在当前文档 | 「关联段落已不存在」+ 摘录 | 重挂、解除 |
| `orphaned` | 选区型批注原文找不到 | 「评论已失联」+ 原文引用 | 重新关联、解除 |
| `detached` | 用户主动剔除/忽略 | 默认不显示，可筛选查看 | 恢复 |
| `source_missing` | 来源实体已删除 | 「来源已删除」+ 标题快照 | 解除、跳转失败提示 |
| `hidden` | 分支/视图不可见 | 「其他分支 N 条」 | 切分支后恢复 |

不变量：

- 失效判定只改锚点状态，**不改正文、不删实体**。
- 不做基于文本相似度的自动重挂；相似度猜错比失效更糟。
- 解除保留记录，不硬删，保证事件与审计可追溯。

#### 5.3 一个章节一个校验器

代码现状是三种节奏：评论没有自动校验；角色锚点靠归档扫描；剧情锚点靠打开节点详情时的惰性校验。类型一多，如果每类各做一套，会出现「同一次删段，评论说还在、剧情说失效、角色没反应」。

建议收敛为一个按章触发的校验器：

```text
章节保存成功
  → 防抖 2 秒，每章只保留一个 job
  → 解析一次 document，收集段落与标题的 pid 集合（含标题块）
  → 并行读取该章各锚点表（均走 chapter_id 索引）
  → 逐条按类型判定（见下表），结合位置命中与来源状态
  → 批量更新状态，写各领域事件/审计（不写正文）
  → 汇总失效数，推给状态栏与批注面板
```

| 类型 | 判定方式 |
| --- | --- |
| 评论 | 走 `resolveCommentAnchor` 的原文 + 前后文重定位（文档坐标），不参与 pid 集合判定；找不到 → `orphaned` |
| 角色锚点 | `pid` 命中后额外比对 `excerpt_hash`；不一致 → `invalid` + `text_changed` |
| 剧情 / 知识 / 备注 | `pid` 命中即 `active`；不在集合 → `invalid` |

| 约束 | 说明 |
| --- | --- |
| fail-open | 校验失败只记日志，不阻断保存、不影响写作 |
| 不跟随按键 | 只在保存成功后触发，避免每次输入扫全章 |
| 幂等 | 同一 `chapter_version` 重复校验结果一致，不重复写事件 |
| 上限 | 单章最多处理 5000 条锚点，超出分批并告警 |
| 不自动重挂 | 只标失效，重挂由用户确认 |
| 可关闭 | 按类型独立开关，关闭后保留数据、不再计算 |

这一条与 [剧情强化设计 §2.11](./剧情-卷P1-方向与总设计.md#part-p1-28) 的「保存成功后防抖 2 秒」一致，只是把范围从剧情锚点扩到全部锚点表。若采纳，需要修订 §2.11「不做后台扫描」的表述为「不做定时扫描，做保存后校验」。

#### 5.4 长期锚定的断裂点

| 场景 | 对锚点的影响 | 建议处理 |
| --- | --- | --- |
| 删除段落 | `pid` 消失，锚点失效 | 标 `invalid`，保留 `excerpt`，提供重挂 |
| 合并段落 | 保留一侧 `pid`，被删侧失效 | 保留侧仍有效；被删侧提示重挂 |
| 拆分段落 | 首半保留 `pid`，后半新 `pid` | 原锚点留在首半；后半需重建 |
| 跨段评论的中间段删除 | 起止段仍在，覆盖范围缩小 | 保持 `attached` + `stale`；不判 `orphaned` |
| AI 整篇替换 | `preservePids` 复用未改段落，改写段新 `pid` | 替换后提示「本章 N 条批注失效」，提供批量重挂 |
| Markdown 双模式往返 | `markdownToDocument` 重新分配 `pid`；后续 `replaceDocumentOperations` 用 `preservePids` 复用 | 必须用端到端用例验证；建议给 `markdownToDocument` 增加可选基准文档，直接复用未改段 `pid` |
| 章节拆分/合并 | 新章新 `pid`，锚点不自动迁移 | 拆分仍人工重挂；**合并已自动迁移**（P1-12：来源章评论迁到目标章并按合并后正文重定位，找不到才 `orphaned`） |
| 跨作品复制/导入导出 | `pid` 重新生成，锚点不跨作品 | 只复制实体，丢弃正文锚点；在导入结果中说明 |
| 备份恢复 | `.sfwork` 保留 `pid` 与锚点 | 恢复后跑一次全量校验；缺失锚点显示 `invalid` |
| 剧情树版本回滚 | 节点可能被删除/重建，锚点级联丢失 | 回滚前统计受影响锚点并二次确认 |
| 知识条目删除/重组 | 引用变成 `source_missing` | 保留标题快照；不自动删除引用 |

其中 **Markdown 双模式** 是最容易被忽略的一条：用户只是切了一下视图，但正文身份的再生路径与保存路径并不相同。上线任何「长期锚点」之前，应先把这条路径纳入端到端验收，而不是只测「装饰能重建」。

#### 5.5 快照策略

| 字段 | 长度 | 用途 | 不做什么 |
| --- | --- | --- | --- |
| `excerpt` | 120 字 | 失效后仍能认出「这里原来是什么」 | 不存全文，不参与搜索索引 |
| `source_label_snapshot` | 120 字 | 来源删除后仍能显示「曾关联哪个节点/条目」 | 不替代实时标题，不用于跳转 |
| `excerpt_hash` | 64 字符 | 判断段落文字是否漂移（角色锚点已有） | 不用于自动重挂 |

展示优先级：来源仍在时用实时 `label`；来源删除时用 `source_label_snapshot` 并加「已删除」文字；段落失效时显示 `excerpt` 与「段落已不存在」。

#### 5.6 P1-12 实施注记：评论锚点自动 orphan（2026-12-22）

| 项 | 落地 |
| --- | --- |
| 定位算法 | `apps/api/src/revision/comment-anchor.ts`：`buildDocumentTextIndex()` 按 `textBetween(0, size, '\n', '\n')` 重建纯文本与每字符文档位置；`resolveCommentAnchor()` 用原文 + 前后文择优（重复句按 `before_text` / `after_text` 打分，再取靠近旧偏移者），命中区间映射回 ProseMirror `start/end` |
| 处理服务 | `apps/api/src/revision/comment-anchor.service.ts`：`CommentAnchorLifecycleService` 只读本章顶层评论（回复跟随父线程），单事务、行锁；`reconcileChapter()` 供手工/测试调用，`scheduleChapterReconcile()` 防抖 2 秒异步执行，失败只记日志 |
| 状态与留痕 | 原文仍在 → `attached`，偏移变化写回并保留评论；找不到 → `orphaned`，不物理删除，`content` / `author_id` / `anchor.original_text` 全部保留；迁移 `1762800003500-comment-anchor-orphan` 增 `anchor_orphaned_reason`（`quote_missing` / `empty_quote` / `invalid_anchor`）与 `anchor_orphaned_at`，恢复时清空 |
| 触发面 | ① 章节保存 `ChapterSaveService.save()`（全书替换=逐章保存，同样覆盖）；② 接受 AI 修订/候选 `RevisionService.resolveOperation()`（`ai_set && accept` 真正写正文后）；③ 章节合并 `ChapterBatchService.merge()`（来源章删除前迁评论、按合并后正文同步重定位，事务内完成） |
| 边界 | 只处理受影响章节，不全量扫描；重复执行无额外写入（幂等）；并发保存由每章防抖 + 行锁收敛；不新增运行态开关 |
| 证据 | `comment-anchor.test.ts`（5）、`comment-anchor.service.test.ts`（7）、`chapter-save.service.test.ts` +1、`revision.service.test.ts` +1、`test/comment-anchor.e2e-spec.ts`（5）；`chapter-batch.service.test.ts`、`chapter-batch.e2e-spec.ts`、`annotation.e2e-spec.ts` 回归通过 |

原 `relocateAnchor` 的字符偏移口径已废弃；跨段评论仍按「起止段任一缺失才判 `orphaned`」的语义在后续 `pid` 方案中评估，本轮不改锚点存储结构。

---

### 六、剧情节点与知识库：能否以批注长期固定

先给判断：批注适合做「写作现场的入口」，不适合做「整理现场的主界面」。作者在正文里需要看见节点与知识，并能一跳到位；但重排剧情树、批量改知识标签、导入导出、切换分支这些整理动作，仍然要在树与库里做。**批注化是桥，不是搬家。**

#### 6.1 剧情节点：固定落点，不搬节点

| 判断 | 结论 |
| --- | --- |
| 能否在正文上长期标出「这个节点落在这一段」 | 能，已有 `plot_node_text_anchors` 设计 |
| 能否把节点标题、摘要、属性存进批注 | 不能。剧情树的版本、diff、分支、导出、AI 建树都依赖 `plot_nodes` |
| 能否让批注替代节点详情 | 不能。批注只给入口与摘要，详情回剧情面板 |
| 能否让批注在节点删除后存活 | 默认不。现有外键是 `ON DELETE CASCADE`；要存活需改 `SET NULL` + 墓碑，属于另一项需求 |

节点的特殊场景：

| 事件 | 对锚点的影响 | 建议 |
| --- | --- | --- |
| 节点改名 | 无影响 | 显示实时标题，不用快照 |
| 节点删除 | 锚点级联删除 | 删除前审计记录锚点数量；UI 二次确认；不建议默认墓碑 |
| 切换分支 | 节点不在当前分支视图 | `hidden`，不计入失效；面板显示「其他分支 N 条」 |
| 树版本回滚 | 节点可能删除/重建 | 回滚前统计受影响锚点并提示；回滚后校验 |
| 树导出/导入 | 导出不含锚点，导入生成新节点 id | 锚点不迁移；在导出说明中写明「正文落点不随树导出」 |

结论：**剧情节点可以「以批注形式长期固定」，但固定的是落点，不是节点。** 节点仍然在树里生长、改名、换分支；正文上的批注只是它在稿纸上的书签。

#### 6.2 知识库：先分清「收录」与「引用」

| 关系 | 语义 | 现有存储 | 能否做正文锚点 |
| --- | --- | --- | --- |
| 收录 | 「这条知识属于本书的资料库」 | `knowledge_work_refs` | 不能。收录是作品级关系，没有正文位置；强行要求段落会逼用户为每条资料编一个落点 |
| 引用 | 「这一段用了这条知识」 | 暂无 | 能。需要新增正文引用表 |

建议新增 `knowledge_text_citations`：

```sql
CREATE TABLE knowledge_text_citations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id              uuid NOT NULL REFERENCES works(id) ON DELETE CASCADE,
  entry_id             uuid NULL REFERENCES knowledge_entries(id) ON DELETE SET NULL,
  entry_title_snapshot varchar(200) NOT NULL DEFAULT '',
  entry_type_snapshot  varchar(16) NOT NULL DEFAULT '',
  chapter_id           uuid NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  paragraph_pid        varchar(36) NOT NULL,
  range_start          integer NULL,
  range_end            integer NULL,
  excerpt              varchar(120) NOT NULL DEFAULT '',
  citation_type        varchar(16) NOT NULL DEFAULT 'reference',
  detached_at          timestamptz NULL,
  created_by           uuid NOT NULL REFERENCES authors(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_ktc_type CHECK (citation_type IN ('reference', 'excerpt', 'inspiration')),
  CONSTRAINT uq_ktc UNIQUE (entry_id, chapter_id, paragraph_pid)
);

CREATE INDEX idx_ktc_chapter ON knowledge_text_citations (chapter_id, paragraph_pid);
CREATE INDEX idx_ktc_entry   ON knowledge_text_citations (entry_id);
CREATE INDEX idx_ktc_work    ON knowledge_text_citations (work_id, detached_at);
```

状态派生，不落 `status` 列：`detached_at` 非空 → `detached`；`entry_id` 为空 → `invalid`；条目软删 → `source_deleted`；否则 `active`。这与 `knowledge_work_refs` 的派生口径一致，避免删除/恢复时补写状态。

`range_start` / `range_end` 若使用，定义为**段内相对偏移**（以该段落文本起点为 0），不沿用评论的文档级偏移；两列为空表示引用整段。这样前文增删不会让引用范围整体漂移。

设计取舍：

| # | 问题 | 建议 | 理由 |
| --- | --- | --- | --- |
| 1 | `entry_id` 删除时级联还是置空 | `ON DELETE SET NULL` + 标题快照 | 知识条目比剧情节点更容易被重组/清理；引用是写作痕迹，值得保留可读线索 |
| 2 | 引用计数怎么算 | `ref_work_count`（收录）与 `citation_count`（正文引用）分开 | 两者回答不同问题：「被几本书收录」与「正文用了几次」 |
| 3 | 同一段能否引用同一条多次 | 唯一键限制为一次，更新范围 | 避免同一段落重复列出同一条 |
| 4 | 是否允许只引用不插入正文 | 允许，`citation_type='reference'` | 「这段参考了这条设定」本身有价值，不必把资料粘进正文 |
| 5 | 引用摘录怎么记 | `citation_type='excerpt'`，保存选区原文到引用表 `excerpt`，不插入正文 | 保留来源与原文，不改变正文、版本与 `content_hash` |
| 6 | 引用是否自动收录到作品库 | 默认自动（2026-12-02 已确认）；仅 `reference` / `excerpt` 自动，`inspiration` 不自动（2026-12-02 已确认）；首版不提供开关（2026-12-02 已确认）；写 `knowledge_work_refs`（幂等，标记 `origin='citation'`）；解除引用不自动移除作品库项 | 避免「正文引用了、作品库却没有」的悬挂；同时保留作者对书架的掌控，可按来源筛选或手动移除 |
| 7 | 可引用范围 | 作者全局库 + 本作品库可见条目 | 跨作者或跨作品私有条目一律 404，避免借引用接口探测他人资料 |

自动收录只写作品库引用（指针 + 有界快照），不复制条目正文；`knowledge_work_refs` 已有 `snapshot_title` / `snapshot_type` / `snapshot_tags` / `snapshot_excerpt` / `snapshot_structured`，可直接复用。需增加 nullable 的 `origin`（`manual` / `citation`），用于筛选与解释「这条是引用带进来的」。

若作者手动移除作品库项而正文仍有引用，保留引用并在批注面板提示「未收录」，不静默删除引用。删除知识条目沿用 M3c-3 语义：软删允许，引用显示「来源已删除，可从回收站恢复」；彻底删除需 `confirm`，引用变「来源已失效」并保留标题快照；不新增硬 409，确认框展示引用计数。

AI 侧的价值：生成任务可以读「本章引用了哪些知识」，作为 `input_summary` 的一部分；但这属于生成上下文设计，需在知识库强化设计中另行评审，本文不直接改任务表。

#### 6.3 哪些类型不该进正文批注

| 类型 | 建议表面 | 理由 |
| --- | --- | --- |
| 待办 | 任务面板 / 右栏 | 它是任务，不是正文关系；可以关联章节或评论，但不需要段落边注 |
| 修订 | 修订层 | 有接受/拒绝生命周期，与「长期批注」语义相反 |
| AI 候选 | 临时装饰 | 未接受即不存在，不应持久化 |
| 草稿来源 | 段首只读小标 | 是元信息，不是用户可操作的批注 |
| 章末钩子 | 章节头 / 钩子台账 | 章级装置，段落级会退化为普通批注 |
| 读者反馈 | 章节头 / 洞察面板 | 章级或区间级，进正文边注会制造噪声 |
| 信息差 | 章节矩阵 | 章级知情状态，不是某一段的批注 |
| 一致性发现 | 边注警告 | 可重算、可忽略；不值得长期锚定，但可以在边注显示 |
| 纯高亮 / 书签 | 不做 | 没有业务语义，容易与搜索命中、修订高亮混淆；若要，作为作者备注的一种样式 |

结论：**正文批注控制在 6 类核心 + 1 类可选**。类型越多，优先级、图例、筛选、无障碍与性能的组合越难收敛。

不把关系型批注做成评论或待办：评论与待办是内容型，带回复、解决、负责人与通知；把节点关联伪装成评论会淹没评论列表，也无法表达节点删除、分支隐藏、引用计数这些实体生命周期。

#### 6.4 建议的批注类型清单

| 类型 | 是否进正文 | 粒度 | 默认形态 | 优先级 | 来源 |
| --- | --- | --- | --- | --- | --- |
| 评论 | 是 | 选区 / 段落 | 行内 + 边注点 | P0 | `comment_threads` |
| 一致性发现 | 是（警告） | 章节 / 段落 | 边注点 | P1 | `consistency_findings` |
| 角色标记 | 是 | 段落 | 行内（现有） | P2 | `character_text_anchors` |
| 剧情落点 | 是 | 段落 | 边注点 + 上下文轨 | P2 | `plot_node_text_anchors` |
| 伏笔事件 | 是 | 章节 + 可选段落 | 边注点 | P2 | `plot_foreshadow_events` |
| 知识引用 | 是 | 段落 | 边注点 + 上下文轨 | P2 | `knowledge_text_citations` |
| 作者备注 | 可选 | 段落 / 选区 | 行内 + 边注点 | P3 | `author_notes` |
| 章末钩子 / 读者反馈 / 信息差 | 否 | 章节 | 章节头 / 面板 | — | 各自表 |

角色标记默认 P2，与 M-Ed-3 现状一致；若要降低视觉噪声，可把行内常驻改为边注点，行内仅在悬停或聚焦时出现。

一致性发现不新增锚点表：边注读取时按当前 `consistency_run` 的 findings 动态投影，检查重跑后旧发现自然消失。真正持久落库的只有评论、角色、剧情、伏笔、知识与作者备注。

---

### 七、交互：批注如何出现在正文里

#### 7.1 三种形态

| 形态 | 做法 | 成本 | 适用 |
| --- | --- | --- | --- |
| 行内标记 | `Decoration.inline` / `Decoration.node`，只对可见区生成 | 与可见锚点数线性，需视口化 | 评论、一致性警告、当前聚焦的批注 |
| 段落边注点 | 每段一个圆点，显示各类型计数；点开浮层 | 与可见段落数线性，与锚点数无关 | 剧情落点、伏笔、知识引用、角色标记 |
| 当前段落上下文轨 | 右栏随光标显示本段的节点、角色、知识、伏笔 | 一次查询 + 防抖，成本低 | 写作时「常驻眼前」的诉求 |

**边注点是本设计的关键**：它把「N 条批注」压成「1 个点 + 计数」，避免 500 条锚点生成 500 个 widget。没有它，多类型批注与 M-Ed-3 的 500 DOM 预算直接冲突。

边注点有两种实现路径：`Decoration.widget`（与装饰层同源，滚动重算由 ProseMirror 负责）或编辑器容器上的绝对定位层（按段落坐标定位，不进 `DecorationSet`）。后者对 ProseMirror 压力更小，但要自行处理滚动、缩放与重排；建议 P0 先用 widget，性能触发后再评估换层。

#### 7.2 优先级与降级

在 [M-Ed-3 §3.3](./编辑器-卷ED4-M-Ed-3与4.md#part-ed4-deco) 的 P0–P3 基础上扩展：

| 优先级 | 类型 | 默认形态 | L1 轻降级 | L2 重降级 | L3 性能模式 |
| --- | --- | --- | --- | --- | --- |
| P0 | 评论 | 行内 + 边注点 | 保留 | 保留 | 关闭并提示 |
| P1 | 归档命中 / 一致性失效 | 边注点，悬停行内 | 仅边注点 | 仅失效计数 | 关闭 |
| P2 | 角色标记 / 剧情 / 伏笔 / 知识 | 边注点 | 边注点 | 关闭 | 关闭 |
| P3 | AI 预览 / 草稿来源 | 仅聚焦时 | 关闭 | 关闭 | 关闭 |

约束：

- 每段最多一个边注点；点内按类型列计数，不按锚点展开。
- 行内标记只对 P0/P1 且可见区生成，沿用 M-Ed-3 的区间索引与 rAF 合并。
- L2 只保留 P0 与失效计数；L3 全部关闭，状态栏提示「批注标记已隐藏」。
- 新增类型必须先进本表，不能绕过优先级直接建 widget。

> AI 预览不是批注，列入 P3 只为统一装饰预算；它仍然只存在于候选未接受期间，不进入批注读取接口。

#### 7.3 统一批注面板

| 区域 | 内容 |
| --- | --- |
| 顶部筛选 | 全部 / 评论 / 剧情 / 知识 / 提示；状态（有效 / 已失效 / 已解除）；只看未解决 |
| 列表项 | 类型图标 + 来源标题 + 摘录 + 状态 + 时间；点击滚动并选中 |
| 详情 | 回各领域面板：评论线程、节点详情、知识条目；统一面板不复制领域表单 |
| 空态 | 「本章还没有批注。选中文字右键，或从剧情/知识面板关联到当前段落。」 |
| 只读 | 可看不可建；与 M-Ed-1 的只读禁用矩阵一致 |
| 冲突 | 保存冲突时禁止新建，提示先解决冲突 |

统一面板解决「一个入口看见全部」，但不替代领域面板。评论的回复树、节点的编辑表单、知识条目的正文都不应搬进批注面板。

#### 7.4 创建入口

| 类型 | 入口 | 说明 |
| --- | --- | --- |
| 评论 | 选区右键「添加评论」（已有） | `comment.add` |
| 知识引用 | 选区右键「引用知识」/ 知识抽屉「关联当前段落」 | 复用 `knowledge.reference` 命令 id，当前能力未就绪 |
| 剧情落点 | 选区右键「关联到剧情节点…」 | 无剧情树时不渲染（C7） |
| 伏笔 | 剧情面板「标记伏笔」或选区右键 | 可选；先做面板入口 |
| 角色标记 | 归档扫描 / 角色面板剔除 | 已有 |
| 作者备注 | 选区右键「添加备注」 | 可选 P3 |

**不提供**泛化的「添加批注」一级菜单。用户面对「批注」二字无法判断该选哪种类型；入口应按业务语义命名，类型由入口决定。

无选区时：评论保留空锚点；剧情/知识允许「关联当前段落」；伏笔允许只记章节。

跨段选区：仍只建一条评论，锚点记起止段与各自段内偏移；边注在覆盖的每一段显示一次，面板显示「跨 N 段」，不拆成 N 条线程。

#### 7.5 可访问性

- 类型不能只靠颜色区分：边注点用图形 + `aria-label` + 文字计数；面板项有类型文字。
- 键盘：可从正文跳到下一个/上一个批注；面板内可 Tab 遍历；浮层焦点不被编辑器抢回。
- 屏幕阅读器：边注点读作「本段有 2 条批注：1 条评论、1 条剧情关联」，而不是「按钮」。
- 失效状态用文字「已失效」「来源已删除」，不用红色单独表达。

---

### 八、数据与接口草案

#### 8.1 新表

| 表 | 是否必须 | 用途 | 备注 |
| --- | --- | --- | --- |
| `knowledge_text_citations` | P1 | 正文引用知识条目 | 见 §6.2 |
| `author_notes` | P3 可选 | 作者私有备注 | 唯一的通用批注实体；不要让剧情/知识数据流入 |
| `annotation_index` | 条件触发 | 聚合读性能 | 见 §4.5；不作为 P0 |

`author_notes` 若做，建议最小字段：`id / work_id / chapter_id / paragraph_pid / range_start / range_end / content / color / status / created_by / timestamps`。它的存在理由只有一个：作者想写一条不属于任何业务实体的边注。若没有这个需求，不要建表。

另需给既有 `knowledge_work_refs` 增加 nullable 的 `origin`（`manual` / `citation`），标记作品库项是由作者手动收录，还是由正文引用自动带入；这是加列，不是新表。

#### 8.2 接口

| 方法 | 路径 | 用途 | 说明 |
| --- | --- | --- | --- |
| GET | `/works/:workId/chapters/:chapterId/annotations` | 本章批注聚合 | 只读；支持 `kinds` / `state` / `includeResolved` |
| POST | `/works/:workId/knowledge-citations` | 建立知识引用 | 幂等；`entry_id` + `chapter_id` + `paragraph_pid` |
| DELETE | `/works/:workId/knowledge-citations/:id` | 解除引用（软删） | 保留记录，置 `detached` |
| POST | `/works/:workId/knowledge-citations/:id/rebind` | 重挂段落 | 同章；跨章 409 |
| GET | `/works/:workId/annotation-health?chapterId=` | 失效计数 | 可选；状态栏与面板角标用 |

沿用统一约定：`/api/v1` 前缀、`SessionGuard`、写操作 `CsrfGuard`、跨作品 404、写请求幂等键、`ok(request, data)` 包装。

错误语义：

| 码 | 场景 |
| --- | --- |
| 404 | 作品/章节/条目不属于当前作者，或不存在 |
| 409 | 跨章重挂、版本冲突、条目正在被删除 |
| 422 | `paragraph_pid` 不在该章正文、`excerpt` 超长、类型非法 |

#### 8.3 契约位置

建议新增 `packages/contracts/src/annotation.ts`，只放共享类型与 Zod schema，不放查询实现。API 侧新增 `ChapterAnnotationService` 做 fan-out，Web 侧新增 `annotation-client.ts` 与边注组件；边注的位置解析复用 `editor-schema` 的 `pid` 工具，不重复实现。

---

### 九、边界与风险

| # | 风险 | 表现 | 应对 |
| --- | --- | --- | --- |
| 1 | 单一事实来源破裂 | 批注 payload 复制节点/条目，实体改了批注不变 | 批注只存 `source_id` + 快照标题；正文与实体永不进批注 |
| 2 | 表数量膨胀 | 每加一类就加一张表，最终十几张锚点表 | 只对「有独立生命周期」的类型建表；章级对象不进锚点层 |
| 3 | 装饰爆炸 | 每条批注一个 widget，长章卡顿 | 段落边注点聚合；行内只对 P0/P1 可见区 |
| 4 | ACL 越权 | 前端过滤掉剧情锚点，但接口已返回 | 服务端按类型过滤；协作者只拿允许的类型 |
| 5 | 失效噪声 | 用户一改稿满屏「已失效」 | 保存后校验 + 状态栏汇总，不弹窗；`text_changed` 只标软失效，不改正文 |
| 6 | 自动重挂猜错 | 相似文本匹配到错误段落，批注挂错地方 | 只提供手工重挂；不自动 |
| 7 | 跨作品污染 | 导入导出把 `pid` 锚点带到新作品 | 跨作品丢弃正文锚点，只复制实体 |
| 8 | 导出承诺不清 | 用户以为导出的 Markdown 带批注 | 默认不导出；如要导出，单独做「批注 sidecar」，不塞正文 |
| 9 | AI 污染 | Agent 直接写长期锚点，把建议当事实 | AI 只产出建议/发现；锚点由用户动作或确定性规则创建 |
| 10 | 评论迁移风险 | 为统一而重写评论锚点，破坏已交付 | 评论保持现状；新增可选 `pid` 列，后续渐进 |
| 11 | 聚合查询慢 | 一章 fan-out 六张表，打开变慢 | 按 `chapter_version` 缓存；超阈值再上投影索引 |
| 12 | 分支/版本不可见 | 切分支后大量锚点「失效」 | 用 `hidden` 而非 `invalid`；回滚/切分支前提示 |

---

### 十、分期与验收

#### 10.1 分期

| 阶段 | 范围 | 交付 | 粗估 | 依赖 |
| --- | --- | --- | --- | --- |
| P0 | 统一读取契约 + 本章聚合接口 + 段落边注点 + 统一面板（评论/角色；剧情锚点可后接） | 不建新表；边注可点、可筛、可跳 | 5–8 人日 | M-Ed-3 视口化；若未上线，边注点需自带视口裁剪 |
| P1 | 知识正文引用 | 新表 + 创建/解除/重挂 + 默认自动收录 + `origin` 标记 + 删除校验含正文引用 | 4–6 人日 | P0；知识库引用账本 |
| P2 | 统一校验器 + 失效修复 | 保存后校验、失效面板、批量重挂/解除 | 5–7 人日 | P0；§2.11 锚点后半程 |
| P3 | 上下文轨 + 作者备注 | 右栏随光标显示本段实体；可选备注表 | 6–8 人日 | P0；右侧面板强化 |
| P4 | 投影索引 | 仅在性能触发时 | 条件 | P0–P2 埋点 |

合计约 20–29 人日，不含评审、回归与真实浏览器性能矩阵。该估算只用于判断量级，不构成排期承诺；立项时须按功能档案拆任务。

验收按阶段递进：TC-ANN-01 需要 P1（知识引用）完成后才能全量执行；P0 先验评论、角色与边注框架，P2 再验失效与重挂。

#### 10.2 验收

| ID | 场景 | 期望 |
| --- | --- | --- |
| TC-ANN-01 | 一章同时有评论、角色、剧情、伏笔、知识引用 | 一次请求返回五类；边注计数与列表一致 |
| TC-ANN-02 | 删除评论所在段落 | 校验后 `orphaned`（已交付，P1-12）；面板可见；原文引用保留；不自动删除 |
| TC-ANN-03 | 角色锚点段落文字被改写 | 标 `invalid` + `stale=true`，原因 `text_changed`；不删除；原文恢复后可重新有效 |
| TC-ANN-04 | 删除剧情节点 | 锚点级联删除；审计记录数量；无孤儿行 |
| TC-ANN-05 | 切换到不含该节点的分支 | 状态 `hidden`；不显示「已失效」；切回恢复 |
| TC-ANN-06 | 删除知识条目 | 引用变 `source_missing`；标题快照可读；不删引用 |
| TC-ANN-07 | AI 整篇替换 | 未改段锚点仍 `active`；改写段 `invalid`；提示 N 条 |
| TC-ANN-08 | Markdown 模式切出再切回 | 未改段锚点仍 `active`；改写段 `invalid`（端到端用例） |
| TC-ANN-09 | 跨作品访问批注 | 404 |
| TC-ANN-10 | 协作者仅有评论权限 | 不返回剧情/知识锚点；评论正常 |
| TC-ANN-11 | 2 万字 / 500 锚点 | 边注 build ≤4ms；DOM ≤500/屏；不触发 L2 |
| TC-ANN-12 | 导出 Markdown / 备份 | 导出不含批注；备份含锚点；`content_hash` 不变 |

---

### 十一、决策与开放问题

已确认决策：

| 日期 | 决策 | 影响 |
| --- | --- | --- |
| 2026-12-02 | 总称统一用「批注（Annotation）」 | 文档、契约与接口命名统一用 `annotation`；现有「注释」组名是否改名留作 UI 评审 |
| 2026-12-02 | 知识引用默认自动收录到作品库 | 创建引用时幂等 ensure `knowledge_work_refs`；自动范围、来源标记与解除规则按 §6.2 执行 |
| 2026-12-02 | `inspiration` 不自动收录 | 仅 `reference` / `excerpt` 自动；`inspiration` 需作者手动收录 |
| 2026-12-02 | 首版不提供自动收录开关 | 固定默认自动；后续按埋点评估是否加设置 |
| 2026-12-02 | 新增 ADR-0005「正文批注与锚点边界」 | 已采纳；M-Ed-6 按 ADR 执行 P0/P1 |

| # | 问题 | 建议默认 |
| --- | --- | --- |
| 1 | 评论是否迁移到 `pid` | P0 不迁移；P2 评估新评论用可选的 `start_pid` / `end_pid` 结构，单段是特例；老评论继续走偏移锚点 |
| 2 | 剧情节点删除是否保留墓碑 | 不保留；`CASCADE` + 删除前审计；墓碑另立需求 |
| 3 | 知识引用删除用 `SET NULL` 还是 `CASCADE` | `SET NULL` + 标题快照；引用是写作痕迹，值得保留 |
| 4 | 同一实体同一段是否允许多个锚点 | 剧情/知识/角色唯一；评论允许多线程（现有语义） |
| 5 | 统一面板是否替代领域面板 | 不替代；列表统一，详情分域 |
| 6 | 是否引入作者备注 | P3 评估；只做一个通用实体，防止变成「批注大表」的入口 |
| 7 | 投影索引何时做 | 聚合 P95 >100ms 或单章 >2000 条锚点时 |
| 8 | `hidden` 是否计入失效统计 | 不计；单独统计「其他分支」 |
| 9 | 批注是否进入 AI 上下文 | 只读、按类型、需评审；批注是线索，不是事实来源 |
| 10 | P2/P3 是否另立 ADR | 是；P2 统一校验器/评论 `pid`、P3 作者备注分别另立 ADR 或并入既有 ADR |
| 11 | 评论失联是否补自动校验 | **已交付（P1-12，2026-12-22）**：坐标系改为 ProseMirror 文档位置；保存/接受候选/合并后按章处理，原文仍在保留并迁移，找不到标 `orphaned` 并记录原因/时间（见 §5.6） |
| 12 | 是否允许批注跨章 | 实体可跨章，锚点不跨章；跨章引用拆成多条 |
| 13 | 选区菜单的「注释」组是否同步改名 | 建议 UI 评审一并改为「批注」；即使不改，接口与契约仍用 `annotation`，不再新增「注释」术语 |

---

### 十二、与现有文档的关系

| 文档 | 关系 | 承接 / 后续 |
| --- | --- | --- |
| [ADR-0005 正文批注与锚点边界](../02-技术与架构/架构决策记录/0005-正文批注与锚点边界决策.md) | 已采纳的前置决策 | 以 ADR 为准；本文保留探讨过程，不再改写结论 |
| [M-Ed-6 正文批注与知识引用](../04-功能交付档案/M-Ed-6-正文批注与知识引用/README.md) | P0/P1 承接档案 | 实现与验收以档案为准；T01–T09、约 16.5 人日 |
| [ADR-0003](../02-技术与架构/架构决策记录/0003-正文块级pid与业务元数据边界.md) | 本文所有方案的前提 | 不改结论；批注层不写正文 |
| [M-Ed-3](./编辑器-卷ED4-M-Ed-3与4.md#part-ed4-deco) | 装饰优先级与视口化的上游 | 扩展 §3.3 优先级表与 §3.5 装饰来源；增加「段落边注点」形态 |
| [剧情节点与正文段落关联设计](./剧情-卷P2-结构与正文关联.md#part-p2-nodes) | 剧情落点的权威设计 | 不改模型；补「分支不可见」与「删除审计」口径 |
| [剧情强化设计 §2.11](./剧情-卷P1-方向与总设计.md#part-p1-28) | 锚点后半程 | 把「单章防抖校验」从剧情扩到全部锚点；修订「不做后台扫描」表述 |
| [知识库引用计数与协作预留](./知识库-卷B-强化与边界.md#part-b5-count) | 引用计数的上游 | 区分 `ref_work_count` 与 `citation_count`；补正文引用 |
| [M2 技术方案 §2.3 / §4.3](../04-功能交付档案/M2-变更协作/02-技术方案.md) | 评论锚点与失联 | 保持模型；坐标系已修正并接入校验链路（P1-12），可选 `pid` 列仍留待 P2 评估 |
| [M-Ed-1 交互细则](./编辑器-卷ED1-M-Ed-1.md#part-ed1-ux) | 菜单与命令注册表 | 复用现有命令 id；新增剧情/知识命令，不新增泛化「添加批注」 |
| [M-Ed-1/2 档案](../04-功能交付档案/M-Ed-1-2-选区菜单与AI内联/README.md) | 已实现菜单与 AI 内联 | 不改已交付；新入口在后续切片接入 |

---

### 十三、一句话回答

**「正文多类型批注」可行，但应当做成正文之上的统一索引与呈现层；「剧情节点、知识库以批注形式长期固定」也可行，但固定的是落点与引用，不是实体本身。真正需要长期维护的是锚点的生命周期，而不是一张装下所有业务的批注表。**

