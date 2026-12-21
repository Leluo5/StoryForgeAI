# 知识库 · 卷 D · 标签与自动打标

> 版本：v1.0 · 状态：**N2 试点合并卷**（2026-12-21）  
> 项目：StoryForgeAI  
> 类型：产品与数据设计（卷 D 单卷权威）  
> 合并策略：**N2** — 本文件为卷 D 唯一正文；下列历史文件名改为 stub 跳转  
> 源分册：标签系统设计 · 管理页与入库 · 自动打标流程 · 提示词 · 验收用例 · 前端组件汇总  
> 不并入： [指定角色提升档案的标签携带细则](./角色档案-卷R2-提升与弧光.md#part-r2-tags)（交叉专题，保持独立）  
> 关联卷：[体系总览](./知识库体系整合优化总览.md) · [卷册门户](./知识库-卷册门户.md) · [挂载 Agent §3.5](./知识库-卷G-挂载Agent与库务.md) · [接口契约 §5.7](../02-技术与架构/接口契约.md)  
> 追溯：[知识库文档簇-追溯表与后续批次](../03-规划与路线/知识库文档簇-追溯表与后续批次-2026-12-21.md)

---

## 卷册导读

| 部 | 锚点 | 原文件 |
|----|------|--------|
| 第一部 标签体系 | [#part-d0-system](#part-d0-system) | 知识库标签系统设计.md |
| 第二部 管理页与入库 | [#part-d1-admin](#part-d1-admin) | 知识库标签管理页与入库打标任务.md |
| 第三部 自动打标流程 | [#part-d2-flow](#part-d2-flow) | 知识库自动打标流程与接口.md |
| 第四部 提示词 | [#part-d3-prompt](#part-d3-prompt) | 知识库自动打标提示词.md |
| 第五部 验收用例 | [#part-d4-acceptance](#part-d4-acceptance) | 知识库标签系统验收用例.md |
| 第六部 前端组件 | [#part-d5-frontend](#part-d5-frontend) | 知识库标签前端组件与类型汇总.md |

### 写入策略冻结摘要（全卷有效）

| 项 | 口径 |
|----|------|
| 信任自动标 | 作者级，**默认 off** |
| off | 只产出 suggestions |
| on | 仅可自动 **merge_empty_only** |
| 人工 tags | 永不被自动路径覆盖/删除 |
| 提示词正文 | 见第四部；实现以代码/常量导出为准时以代码为准 |

> **状态（2026-12-22，D-6 前后端均已交付）**：作者级 `trust_auto_tag` 默认 **off**；只作用于 `kb.auto_tag` 的自动 apply；任务级 `tag_mode` 仍管合并方式（缺省 `merge_empty_only`）；D29 不变。已落地：设置读写 `GET/PUT /api/v1/knowledge/settings`，存储 `site_config.trust_auto_tag`（迁移 `1762800003400`），Job 成功后 on 时自动 apply 一次并写审计（`operator=system` / `trust_auto_tag=true` / `applied_count`），失败不阻断 Job（记 `result.meta.auto_apply`）。不扩到 `kb.link_suggest` / `kb.consistency_check`，不是运行态开关。前端（2026-12-22）：库务任务面板顶部「信任自动标」开关 + 任务详情自动应用结果展示（见卷 G §3.5 与本文第六部实现注记）。

### 冲突裁决

1. 代码 + 契约  
2. **本卷**  
3. 挂载设计 / 总览决策表  
4. 归档快照中的旧分册正文  


---

## 第一部　标签体系（数据模型与交互） {#part-d0-system}

> 源分册：`知识库标签系统设计.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-D/`）

---

### 一、设计目标与定位

| 项 | 说明 |
| --- | --- |
| 定位 | 为知识库条目提供可检索、可聚合、可复用的标注体系，支撑筛选、关联推荐与 Agent 上下文注入 |
| 核心价值 | ① 快速按主题/用途/情绪等维度检索；② 跨类型聚合（如「反转」「世界观」同时覆盖 novel / setting / technique）；③ 为自动推荐与子图注入提供弱监督信号 |
| 与 type 关系 | `type` 是**硬分类**（互斥、机器判定优先）；`tags` 是**软标注**（多值、用户/系统可叠加），二者互补而非替代 |
| 范围 | 全局库与作品库共用同一套标签命名空间（作者级）；作品维度仅做筛选过滤，不单独建标签库 |

---

### 二、标签数据模型

#### 2.1 标签实体（Tag）

```ts
interface Tag {
  id: string;                    // UUID
  author_id: string;             // 归属作者（作者级命名空间）
  name: string;                  // 展示名，≤32 字，去首尾空格
  slug: string;                  // 规范化键：小写、去空格/标点、同义词归一后唯一
  category: TagCategory;         // 见 2.2
  color?: string;                // 可选色值，默认按 category 映射
  description?: string;          // ≤200 字，管理页展示
  is_system: boolean;            // 系统预置标签，不可删除，可禁用
  is_pinned: boolean;            // 用户置顶，优先出现在选择器
  usage_count: number;           // 被引用次数（冗余计数，异步更新）
  created_at: string;
  updated_at: string;
}
```

**唯一约束**：`(author_id, slug)` 唯一。创建或重命名时做 slug 冲突检测。

#### 2.2 标签分类（TagCategory）

用于管理页分组、选择器分区与默认颜色，**不作为条目筛选的硬维度**（筛选仍按标签本身）。

| 代码 | 中文名 | 用途说明 | 默认色 Token |
|------|--------|----------|--------------|
| `theme` | 主题题材 | 玄幻、都市、科幻、历史、言情、悬疑等 | `--cyan-500` |
| `element` | 元素母题 | 反转、救赎、穿越、系统、权谋、甜宠、虐心等 | `--brand-500` |
| `craft` | 技法结构 | 三幕、英雄之旅、伏笔、对话、环境描写、节奏 | `--success` |
| `mood` | 情绪氛围 | 压抑、燃、治愈、荒诞、浪漫、紧张 | `--warning` |
| `usage` | 用途场景 | 可引用、待拆解、灵感源、对标、已归档 | `--text-secondary` |
| `entity` | 实体关联 | 角色名、势力名、地点名等（弱实体，非图谱节点） | `--info` |
| `custom` | 自定义 | 用户自由创建、未归入上述类 | `--border-color` 灰系 |

系统预置一批高频标签（见附录 A），归入对应 category，`is_system = true`。

#### 2.3 条目侧字段

在现有通用字段上明确语义：

| 字段 | 类型 | 说明 |
|------|------|------|
| `tags` | `string[]` | **存储 tag.slug 列表**（不是展示名），有序；顺序表示用户/系统标注优先级 |
| `tag_meta`（可选扩展） | `Record<string, TagMeta>` | 按需：标注来源、置信度、时间 |

```ts
interface TagMeta {
  source: 'user' | 'auto' | 'import' | 'promotion';  // promotion = 从 novel 指定角色提升等流程带入
  confidence?: number;   // 0–1，仅 auto 有意义
  assigned_at: string;
}
```

MVP 可仅用 `tags: string[]`；`tag_meta` 作为后续增强，不阻塞筛选与展示。

> **实现状态（2026-12-21 · D-5 方案 C「标签双出参」）**：存量代码中 `tags` 实际存**展示名**且未做 slug 迁移，
> 本期不改变 `tags` 口径；条目响应新增 `tag_refs: [{ slug, name, scope, work_id }]` 暴露 slug 与双域归属，
> 前端按 slug/scope 渲染并处理同名双域标签，`tag_meta` 仍为后续增强。
> 输入（录入 / 更新）兼容展示名与 slug：服务端按 `tagSlug()` 归一化后匹配既有标签，只传展示名的旧调用不变。
> 接口细节见 [接口契约 §5.0 / §5.4](../02-技术与架构/接口契约.md)。

#### 2.4 存储建议

- `Tag` 表：作者级主数据。  
- 条目 `tags`：JSONB 数组存 slug。  
- 可选关联表 `entry_tags(entry_id, tag_id, source, confidence, assigned_at)` 便于统计与级联；若坚持单表，则靠 `usage_count` 异步维护。  
- 索引：条目侧 GIN on `tags`；Tag 侧 `(author_id, slug)`、`(author_id, category)`。

---

### 三、命名与归一规则

#### 3.1 展示名与 slug

1. 展示名：用户可见，允许中英文、数字、少量符号（`·` `-` `/`），禁止首尾空格与连续空白。  
2. slug 生成：  
   - 转小写；  
   - 去除空格与标点（保留中文）；  
   - 同义词表替换（如「反转」←「大反转」「翻转」）；  
   - 若冲突则提示用户合并或改名。  
3. 长度：展示名 ≤32 字符；slug ≤48。

#### 3.2 同义词与合并

- 维护作者级同义词映射（系统预置 + 用户补充）：`alias → canonical_slug`。  
- 录入/自动标注时先走映射再写入。  
- 管理页支持「合并标签」：将 A 的引用全部改为 B，并软删或禁用 A。

#### 3.3 禁止与建议

| 规则 | 说明 |
|------|------|
| 禁止与 type 同名作为唯一标签 | 如单独打 `novel` 无意义；可打「长篇」「短篇」等 |
| 避免过细实体堆砌 | 角色/势力优先用图谱或 `character` 条目；`entity` 类标签仅作弱提示 |
| 单条目标签数量 | 建议 ≤12；超过时选择器提示「过多可能影响检索」 |
| 空标签 | 不允许创建空名或仅符号的标签 |

---

### 四、自动标注策略

#### 4.1 触发时机

| 时机 | 行为 |
|------|------|
| 录入完成并完成类型判定 / 结构化 | 调用自动打标，写入 `source: auto` |
| 用户编辑原文或 structured 后保存 | 可增量建议（不强制覆盖用户标签） |
| 批量导入 | 导入流水线中统一跑自动打标 |
| 手动「重新建议标签」 | 详情页或批量操作触发 |

#### 4.2 规则 + LLM 混合

1. **规则层（优先、可解释）**  
   - 基于 type 与 structured 关键字段关键词：如 novel 的「世界观」块命中「修真」→ 建议 `theme:玄幻`；plot 节拍含「反转」→ `element:反转`。  
   - 标题/摘要正则与词表匹配。  
2. **LLM 层（补充）**  
   - 输入：type、title、summary 或前 N 字、已有 tags。  
   - 输出：建议 slug 列表 + 可选 category + confidence。  
   - 约束：只从系统预置 + 作者已有标签中选，或允许「新标签候选」但需用户确认后入库。  
3. **合并策略**  
   - 用户已选标签永不被自动删除。  
   - 自动建议以 Chip 形式展示「建议添加」，一键采纳或忽略。  
   - confidence &lt; 0.6 默认不自动写入，仅展示建议。

#### 4.3 与提示词的关系

自动打标 Prompt 单独维护，与类型判定 / 结构化拆分解耦，避免一次调用过重。

- 文档：[知识库自动打标提示词](./知识库-卷D-标签与自动打标.md#part-d3-prompt)（v1.0）
- 代码：`02-技术与架构/knowledge-prompts/tagSuggestion.ts`（`TAG_SUGGESTION_SYSTEM_PROMPT` + `buildTagSuggestionUserPrompt`）

---


### 五、交互设计

#### 5.1 标签 Chip 视觉

- 高度 24px，圆角 4px，字号 12px。  
- 背景：按 category 浅色（或 `--brand-100` / cyan 浅色）；文字 `--text-primary`。  
- 可关闭（详情编辑态）：右侧 ×。  
- 列表卡片：最多显示 3 个 +「+N」；抽屉卡片最多 2 个。  
- 系统标签可加细小图标或「系统」角标（管理页用）。

#### 5.2 选择与编辑（详情区 / 录入面板）

```
┌─────────────────────────────────────────────────────────────┐
│ 标签                                                         │
│ [玄幻 ×] [反转 ×] [世界观 ×]  [+ 添加标签]                   │
│                                                              │
│ 下拉/弹出：                                                   │
│  搜索框「输入或搜索标签」                                     │
│  ── 置顶 ──                                                  │
│  ── 主题题材 ──  玄幻 都市 科幻 …                             │
│  ── 元素母题 ──  反转 救赎 …                                  │
│  ── 最近使用 ──                                              │
│  ── 创建「xxx」为新标签 ──（选 category 可选）                  │
└─────────────────────────────────────────────────────────────┘
```

- 支持键盘：输入即搜，Enter 选中首项或创建。  
- 创建新标签：默认 category = `custom`，可事后在管理页调整。  
- 批量编辑：多选条目后「统一添加标签 / 移除标签」。

#### 5.3 筛选（方案 C 左侧 + 工具栏；方案 D 筛选条）

- 标签筛选为**多选、交集**（选中的标签条目须全部包含）。  
- 左侧「标签云 / 树」：按 category 折叠；点击加入筛选 Chip；显示 usage_count。  
- 工具栏「标签选择器」与左侧同步。  
- 「管理标签」入口：跳转标签管理子页或右侧抽屉。

#### 5.4 标签管理页（全局）

入口：方案 C 左侧「管理标签」或 Header 次要入口。

功能清单：

| 功能 | 说明 |
|------|------|
| 列表 / 按 category 分组 | 名称、slug、usage_count、系统标记、置顶 |
| 新建 / 重命名 / 改 category / 改色 | 重命名触发 slug 更新与冲突检测 |
| 合并 | 选源标签 → 目标标签 → 确认后迁移引用 |
| 禁用 / 删除 | 系统标签仅可禁用；有引用时删除需二次确认并提示迁移 |
| 置顶 / 取消置顶 | 影响选择器排序 |
| 同义词管理 | 简单 key → canonical 列表 |
| 导出 / 导入标签表 | JSON，便于跨设备或备份 |

线框、状态机与入库异步打标任务见：[知识库标签管理页与入库打标任务](./知识库-卷D-标签与自动打标.md#part-d1-admin)。

#### 5.5 空态与边界

- 无任何标签：选择器展示系统预置 + 「创建第一个标签」引导。  
- 筛选无结果：与方案 C/D 一致，「无匹配」+ 清除筛选。  
- 标签被删后条目残留 slug：展示为灰色「未知标签」Chip，点击可清理或重新绑定。

---

### 六、与现有模块的衔接

| 模块 | 衔接方式 |
|------|----------|
| 方案 C 列表/详情 | 卡片展示 tags；详情可编辑；左侧标签云筛选 |
| 方案 D 抽屉 | 紧凑 Chip；筛选条支持标签；简易详情可「添加标签」 |
| 类型判定 / 结构化 | 自动打标在其后执行；structured 中的 `tag_list`（如 article）可映射为建议 tags，最终以条目 `tags` 为准 |
| 角色档案 / 指定提升 | 提升流程可携带原 novel 相关 tags；角色名可作为 `entity` 建议 |
| 子图注入 / Agent | tags 可作为过滤与优先级弱信号（例如优先注入带「可引用」「核心设定」的条目）；具体策略在注入文档中引用本体系 |
| 导入导出 | Markdown front-matter 或 JSON 中带 `tags: []`；导入时走同义词归一 |

---

### 七、接口契约（草案）

```text
GET    /api/tags?category=&q=&pinned=          # 列表/搜索
POST   /api/tags                               # 创建 { name, category?, color? }
PATCH  /api/tags/:id                           # 更新
POST   /api/tags/merge                         # { from_id, to_id }
DELETE /api/tags/:id                           # 软删或禁用

POST   /api/knowledge/:id/tags                 # 增量 { add: [], remove: [] }
POST   /api/knowledge/batch/tags               # 批量 { entry_ids, add, remove }
POST   /api/knowledge/:id/tags/suggest         # 触发自动建议，返回建议列表
```

条目读写接口中 `tags` 字段始终为 slug 数组；前端用 Tag 主数据做 name 映射。

> **实现注记（2026-12-21 · D-5 方案 C）**：本期 `tags` 仍返回展示名数组（存量未迁移）；每个条目响应同时返回
> `tag_refs`（`slug` / `name` / `scope` / `work_id`）作为主键口径，前端以 `tag_refs` 区分双域同名标签。
> 输入兼容展示名与 slug，服务端按 `tagSlug()` 归一化匹配，同一请求内归一化结果相同的多项只保留一条关联。

---

### 八、验收要点

- [ ] 创建/重命名/合并后，条目筛选与展示立即一致，无残留错误 slug（或有「未知标签」兜底）。  
- [ ] 自动建议不覆盖用户已选标签；低置信度仅展示不写入。  
- [ ] 方案 C 标签云与工具栏筛选为交集，多选 Chip 可清除。  
- [ ] 单条目 ≤12 个标签时体验流畅；超过有提示。  
- [ ] 系统预置标签不可删除，可禁用；自定义可删。  
- [ ] 深浅主题下 Chip 对比度符合《UI设计规范》。  
- [ ] 与 type 筛选可组合使用，互不干扰。

---

### 附录 A · 系统预置标签（首批）

| category | 预置 name（示例） |
|----------|-------------------|
| theme | 玄幻、仙侠、都市、科幻、历史、军事、游戏、悬疑、言情、奇幻 |
| element | 反转、救赎、穿越、重生、系统、权谋、甜宠、虐心、群像、单女主/单男主 |
| craft | 三幕结构、英雄之旅、伏笔、悬念、对话、环境描写、节奏、视角 |
| mood | 燃、压抑、治愈、荒诞、浪漫、紧张、幽默 |
| usage | 可引用、待拆解、灵感源、对标、核心设定、已归档 |

具体列表实现时可落在配置或 seed 数据中，支持运营/版本增量。

---

### 附录 B · 与 structured.tag_list 的关系

部分类型（如 article）的 `structured` 内含 `tag_list`。约定：

- `structured.tag_list`：结构化拆分时模型产出的**内容要点标签**，偏内容摘要。  
- 条目级 `tags`：**用户可见、可筛选的标注体系**。  
- 自动打标可将 `tag_list` 作为候选来源之一，经同义词归一后进入建议；用户采纳后写入 `tags`。二者不必强制双向同步，避免编辑冲突。

---

*本文档为标签系统设计输出，供产品确认与前后端实现。落地后请在「知识库与角色图谱文档索引」中挂接，并视需要更新数据结构设计与接口契约。*


---

## 第二部　标签管理页与入库打标任务 {#part-d1-admin}

> 源分册：`知识库标签管理页与入库打标任务.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-D/`）

### 一、标签管理页定位

| 项 | 说明 |
| --- | --- |
| 定位 | 作者级标签主数据的集中治理（非条目详情内的轻量编辑） |
| 入口 | 方案 C 左侧导航「管理标签」；Header 次要「标签」；URL 建议 `/knowledge/tags` |
| 与方案 C 关系 | **同壳替换中间+右侧**，或独立全页；左侧可保留类型筛选或改为管理导航 |
| 断点 | 与方案 C 一致：1024 / 1440 |

推荐布局：**左分类导航 + 中列表 + 右编辑抽屉**（合并/同义词用居中 Modal）。

---

### 二、整体线框

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ Header：知识库管理中心 · 标签管理          [新建标签]  [导入] [导出]          │
├──────────────┬──────────────────────────────────────────┬───────────────────┤
│ 左 200–240px │ 中列表 flex-1                            │ 右抽屉 360–400px  │
│              │                                          │ （选中时打开）     │
│ 全部 (n)     │  搜索 [        ]  仅系统□  仅自定义□      │                   │
│ 主题题材     │  排序：使用次数▼ / 名称 / 最近更新         │  名称 [        ]  │
│ 元素母题     │                                          │  slug  只读/提示   │
│ 技法结构     │  ┌────────────────────────────────────┐  │  category 下拉    │
│ 情绪氛围     │  │ ☆ 玄幻  system  128 次  [···]      │  │  颜色             │
│ 用途场景     │  │ ☆ 反转         96 次   [···]      │  │  描述             │
│ 实体关联     │  │   待拆解       12 次   [···]      │  │  置顶开关         │
│ 自定义       │  └────────────────────────────────────┘  │  系统只读标记     │
│              │                                          │  ─────────────    │
│ 置顶区快捷   │  底部分页                                │  [保存] [合并…]   │
│              │                                          │  [禁用/删除]      │
└──────────────┴──────────────────────────────────────────┴───────────────────┘
```

行内 `[···]` 菜单：编辑（打开右抽屉）、置顶/取消、合并到…、查看引用条目、禁用/删除。

---

### 三、组件与交互

#### 3.1 列表行

```
┌────────────────────────────────────────────────────────────┐
│ [钉] 名称          类别徽章    系统?   usage_count   [···] │
│       slug 次要色                                          │
└────────────────────────────────────────────────────────────┘
```

- 钉：`is_pinned`，点击切换（乐观更新 + PATCH）。  
- 系统标签：小徽章「系统」，不可删除，可禁用。  
- 点击行：打开右侧编辑抽屉。  
- 禁用态：整行降低透明度 + 「已禁用」；默认列表可开关「显示已禁用」。

#### 3.2 新建 / 编辑抽屉

| 字段 | 规则 |
|------|------|
| 名称 | 必填 ≤32；失焦预览 slug |
| slug | 自动生成，冲突时红字 + 禁止保存 |
| category | 七选一，默认 `custom` |
| color | 可选，空则用 category 默认色 |
| description | ≤200 |
| is_pinned | 开关 |

保存：`POST` 或 `PATCH`；成功 Toast + 列表刷新对应该行。

#### 3.3 合并 Modal

```
将 [源标签 A] 合并到 [目标标签 B ▼]
说明：所有使用 A 的条目将改为 B，A 将被禁用/删除。
[取消]  [确认合并]
```

- 确认后 `POST /api/tags/merge`。  
- 进行中按钮 loading；成功后关闭 Modal，列表移除或标记源标签。  
- 禁止 A、B 为同一 id；系统标签作源时二次文案提示「系统预置将被禁用」。

#### 3.4 同义词（简易）

MVP：在编辑抽屉增加「别名」多行输入（每行一个 surface），保存时写入作者级 synonym 表或 Tag 扩展字段 `aliases: string[]`。  
匹配入库打标时：`buildSynonymMap(系统seed ∪ 作者别名)`。

完整「同义词管理页」可二期：表格 key → canonical。

#### 3.5 导入 / 导出

- 导出：当前作者标签 JSON（name, slug, category, color, aliases, is_pinned）。  
- 导入：预览冲突（同 slug）→ 策略：跳过 / 覆盖元数据 / 重命名。  
- 不自动改写条目标签引用（除非用户勾选「按同名合并引用」）。

---

### 四、标签管理页状态机

```text
                     ┌──────────┐
                     │  empty   │  无标签且未加载系统 seed
                     └────┬─────┘
                          │ 首次进入 hydrate / seed
                          ▼
┌──────────┐  搜索/筛选   ┌──────────┐
│  loading │─────────────▶│  list    │◀──── refresh
└────┬─────┘              └────┬─────┘
     │ fail                    │ select row
     ▼                         ▼
┌──────────┐              ┌──────────┐
│  error   │              │  editing │ 右抽屉
└──────────┘              └────┬─────┘
                               │ save / merge / delete
                               ▼
                          ┌──────────┐
                          │  saving  │ → success → list
                          └────┬─────┘ → fail → editing + toast
                               │
                     open merge│
                               ▼
                          ┌──────────┐
                          │  merging │ → list
                          └──────────┘
```

| 状态 | UI |
|------|-----|
| loading | 列表骨架屏 |
| empty | 插画 + 「初始化系统标签」主按钮（调用 seed 接口或前端写 SYSTEM_TAG_SEEDS） |
| error | 错误条 + 重试 |
| editing | 抽屉打开；有脏数据时关闭需确认 |
| saving / merging | 主按钮 spinner，防重复提交 |

---

### 五、入库自动打标异步任务

#### 5.1 目标

条目在 **类型判定 + 结构化成功** 后，异步生成标签建议并按策略预填，不阻塞 `POST /api/knowledge` 响应。

#### 5.2 任务载荷

```ts
interface KnowledgeAutoTagJob {
  job_id: string;
  entry_id: string;
  author_id: string;
  /** 创建任务时的内容版本，完成时校验避免写脏 */
  content_hash: string;
  trigger: 'ingest' | 'reprocess' | 'import';
  /** 默认 true：≥0.8 受控词写入 source=auto */
  apply_prefill: boolean;
  attempt: number;
  enqueued_at: string;
}
```

队列名建议：`knowledge.auto_tag`（与 outline 提取分队列，避免互相饿死）。

#### 5.3 入队时机

| 时机 | apply_prefill |
|------|----------------|
| 单条录入结构化成功 | `true`（产品可配置） |
| 用户「重新建议」且勾选预填 | 同步 API 已覆盖，可不入队 |
| 批量导入 `auto_tag: true` | `true` |
| 结构化失败 | **不入队** |
| 仅改 tags、未改正文 | 不入队 |

#### 5.4 Worker 伪代码

```ts
async function handleAutoTagJob(job: KnowledgeAutoTagJob) {
  const entry = await loadEntry(job.entry_id);
  if (!entry || entry.content_hash !== job.content_hash) {
    return; // 过期，静默丢弃
  }

  const existingNames = await slugsToNames(entry.tags);
  const allowed = await listAllowedTagNames(job.author_id); // 系统 ∪ 作者

  const text = [entry.title, digestStructured(entry.structured), entry.raw_content]
    .filter(Boolean)
    .join('\n')
    .slice(0, 12_000);

  const ruleHits = matchTagsByDictionary(text, {
    type: entry.type,
    excludeNames: new Set(existingNames.map(normalizeSurface)),
  });

  let llm: TagSuggestionResult | null = null;
  try {
    const user = buildTagSuggestionUserPrompt({
      type: entry.type,
      title: entry.title,
      existingTagNames: existingNames,
      allowedTagNames: allowed,
      structuredDigest: digestStructured(entry.structured),
      contentExcerpt: entry.raw_content.slice(0, 2500),
    });
    const raw = await llmChat({
      system: TAG_SUGGESTION_SYSTEM_PROMPT,
      user,
      timeoutMs: 20_000,
    });
    llm = parseTagSuggestionResult(raw);
  } catch {
    llm = null; // fail-open
  }

  const merged = mergeTagSuggestions(ruleHits, llm, {
    existingTagNames: existingNames,
    allowedTagNames: allowed,
  });

  // 可选：缓存建议供 UI「查看入库建议」
  await saveTagSuggestionCache(entry.id, merged);

  if (job.apply_prefill) {
    const slugs = pickPrefillSlugs(merged, {
      threshold: 0.8,
      allowedTagNames: allowed,
    });
    if (slugs.length) {
      await addTagsToEntry(entry.id, slugs, { source: 'auto' });
      // 仅 add，永不 remove 用户标签
    }
  }
}
```

#### 5.5 重试与死信

| 情况 | 策略 |
|------|------|
| 瞬时 LLM / DB 错误 | 指数退避，最多 3 次（`attempt`） |
| content_hash 不匹配 | 不重试 |
| 条目已删除 | 不重试 |
| 超过次数 | 进死信队列；条目无标签也保持可用来；可手工 `tags/suggest` |

#### 5.6 与前端的可见性

- 录入成功 Toast：「正在生成标签…」（可选，2s 内完成则可不提示）。  
- 详情页：若 cache 有建议且尚未全部采纳，显示弱提示「有自动建议」。  
- 不设强制 SSE；需要时可轮询 `GET /api/knowledge/:id` 的 `tags` 或后续加 `tag_suggest_status`。

#### 5.7 可选内部 API

```text
POST /api/internal/knowledge/auto-tag/enqueue
  { entry_id, content_hash, trigger, apply_prefill }

GET  /api/knowledge/:id/tag-suggestions   # 读 cache，供 UI
```

对外主路径仍以 `POST /api/knowledge/:id/tags/suggest` 为准。

---

### 六、验收要点

**管理页**

- [ ] 按 category 筛选与搜索可用；置顶排序正确  
- [ ] 新建 slug 冲突有明确错误  
- [ ] 合并后条目检索按新标签命中，旧 slug 无残留（或未知 Chip 可清理）  
- [ ] 系统标签不可物理删除  
- [ ] 脏编辑关闭有确认  

**异步任务**

- [ ] 入库响应不因打标变慢（p99 与关闭打标时同量级）  
- [ ] content_hash 过期不写回  
- [ ] 预填只 add ≥0.8 受控词  
- [ ] LLM 全失败时仍可能有规则标签  
- [ ] 用户手工标签在任务完成后仍在  

---

### 七、实现顺序建议

1. Tag CRUD + 列表页（无合并）  
2. 合并 + usage_count 维护  
3. 规则层同步打标（入库后可先同步简化版）  
4. 队列异步 + cache  
5. 同义词 / 导入导出  

---

*本文与《知识库标签系统设计》《自动打标流程与接口》一并作为标签能力落地依据。*


---

## 第三部　自动打标流程与接口 {#part-d2-flow}

> 源分册：`知识库自动打标流程与接口.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-D/`）

### 一、端到端流水线

```text
入库 / 保存 / 用户点「重新建议」
        │
        ▼
┌───────────────────┐
│ 1. 准备上下文      │  type, title, existing tags, raw 截断,
│                   │  structured digest, allowed 词表
└─────────┬─────────┘
          ▼
┌───────────────────┐
│ 2. 规则层匹配      │  matchTagsByDictionary(text)
│                   │  + TYPE_CATEGORY_PRIORS
└─────────┬─────────┘
          ▼
┌───────────────────┐
│ 3. LLM 建议（可选） │  TAG_SUGGESTION_SYSTEM_PROMPT
│                   │  超时/失败 → llm=null（fail-open）
└─────────┬─────────┘
          ▼
┌───────────────────┐
│ 4. 解析与合并      │  parseTagSuggestionResult
│                   │  mergeTagSuggestions
└─────────┬─────────┘
          ▼
┌───────────────────┐
│ 5. 写入策略        │  默认（信任自动标 off）：只返回建议
│                   │  信任 on：可自动 merge_empty_only
│                   │  用户已有 tags 永不删除/覆盖
└───────────────────┘
```

**触发点**

| 触发 | 是否自动写 tags | 说明 |
|------|-----------------|------|
| 首次入库且结构化成功 | **仅当**作者 `trust_auto_tag=true` | 默认 off → 只建议；on → Job 成功后自动 merge_empty_only |
| 用户编辑正文/structured 后保存 | 否 | 仅可选「有新建议」提示 |
| `POST .../tags/suggest` | 否（除非显式 `apply_prefill`） | 「重新建议标签」 |
| 批量导入 | 受 `auto_tag` 与 **信任自动标** 共同约束 | `auto_tag:true` 只保证跑建议任务；写库仍看信任开关 |

**信任自动标**（作者级，默认 **off**）：见 [挂载 Agent 设计 §3.5](./知识库-卷G-挂载Agent与库务.md)。与接口契约 §5.7.5 一致。**2026-12-22（D-6）已交付**：仅作用于 `kb.auto_tag` 自动 apply（`tag_mode=merge_empty_only`），设置读写走 `GET/PUT /api/v1/knowledge/settings`，存储 `site_config.trust_auto_tag`；默认 off 时保持人工 apply。**前端（2026-12-22）**：开关落在知识库管理中心「AI 库务任务」面板顶部（默认 off，带加载 / 保存 / 失败重试），任务详情按 `result.meta.auto_apply` 展示 applied 条数或 failed 原因（failed 提供人工 apply 入口）；已自动消费仍只读展示。

---

### 二、规则层词典

- Seed：`SYSTEM_TAG_SEEDS`（题材 / 元素 / 技法 / 情绪 / 用途）
- 同义词：`aliases` → 规范 `name`（`buildSynonymMap`）
- 匹配：对 `title + digest + content` 规范化后做 **包含匹配**，长词优先
- 基础 confidence：`0.85`，再叠加 `TYPE_CATEGORY_PRIORS`（上限 1.0）
- 排除：`existingTagNames`

作者自定义标签加入「允许列表」后，由 LLM 层覆盖；规则层默认只跑系统 seed（可扩展传入作者高频词）。

---

### 三、解析与合并约定

| 情况 | 行为 |
|------|------|
| LLM 非 JSON / 缺字段 | `llm_dropped=true`，仅用规则命中 |
| suggestion.name 不在允许列表 | 降级入 `new_tag_candidates` |
| 与规则同名 | confidence 取 max，`source=both` |
| 已有用户标签 | 两侧均剔除 |
| 数量 | suggestions ≤ 8，candidates ≤ 3 |

预填辅助：`pickPrefillSlugs(merged, { threshold: 0.8, allowedTagNames })`。

---

### 四、接口契约（标签与建议）

统一响应包：`{"code":0,"data":...,"message":"ok"}`。

#### 4.1 标签主数据

##### `GET /api/tags`

| 查询 | 说明 |
|------|------|
| `q` | 名称模糊搜索 |
| `category` | 可选过滤 |
| `pinned` | `true` 仅置顶 |
| `include_system` | 默认 true |

`data`: `{ items: Tag[] }`

##### `POST /api/tags`

```json
{ "name": "灵根", "category": "element", "color": null }
```

冲突：`409` slug 已存在。

##### `PATCH /api/tags/:id`

可改 `name` / `category` / `color` / `is_pinned` / `description`；系统标签不可改 `is_system`。

##### `POST /api/tags/merge`

```json
{ "from_id": "...", "to_id": "..." }
```

迁移所有条目引用后禁用或软删 `from`。

##### `DELETE /api/tags/:id`

系统标签 → 仅禁用；有引用时需 `?force=1` 或先合并。

---

#### 4.2 条目标签

##### `POST /api/knowledge/:id/tags`

增量：

```json
{ "add": ["反转", "玄幻"], "remove": ["待拆解"] }
```

`add`/`remove` 为 **slug 或展示名**（服务端归一）。
`data`: `{ tags: string[] }`（当前 slug 列表）

> **落地（2026-12-21）**：`POST /api/v1/knowledge/:entryId/tags` 已实现；服务端按 `tagSlug()` 归一后只对 `knowledge_entry_tags` 做差量增删（集合语义 `(当前 ∪ add) \ remove`，同批 add/remove 同名时 remove 生效），不重置未提交标签；标签主数据同库同名复用，不新建重复标签。响应 `{ tags }`（展示名，与列表/详情 `tags` 字段同口径；列表/详情另按 D-5 方案 C 输出 `tag_refs`，本端点按本节契约保持 `{ tags }`）。

##### `POST /api/knowledge/batch/tags`

```json
{ "entry_ids": ["..."], "add": ["可引用"], "remove": [] }
```

> **落地（2026-12-21）**：逐条执行，响应 `{ updated: string[], rejected: string[] }`；跨作者/不存在条目计入 `rejected`，部分失败不整批回滚（与 `entries/batch/flags` 同口径）。

---

#### 4.3 重新建议

##### `POST /api/knowledge/:id/tags/suggest`

| 项 | 内容 |
|----|------|
| 请求体 | `{ "apply_prefill": false, "content_override": null }` 均可选 |
| 行为 | 跑规则 + LLM 合并；**默认不写库** |
| `apply_prefill: true` | 将 ≥0.8 受控词写入条目（source=auto），仍不删用户标签 |

响应 `data`：

```json
{
  "suggestions": [
    {
      "name": "反转",
      "slug": "反转",
      "category": "element",
      "confidence": 0.92,
      "reason": "...",
      "source": "both"
    }
  ],
  "new_tag_candidates": [],
  "prefilled": [],
  "llm_dropped": false
}
```

错误：`404` 条目不存在；`429` 建议频率限制；上游失败时 `code=0` 且 `llm_dropped=true`（仅规则，fail-open）。

---

### 五、UI 状态（重新建议）

#### 5.1 入口

- 方案 C 详情区标签编辑旁：`[重新建议]` 文字按钮
- 录入完成 Toast 可带「查看标签建议」
- 批量：多选后工具栏「建议标签」（只生成预览，确认后 batch add）

#### 5.2 状态机

```text
idle → loading → result
              ↘ error（可重试，条目保持原 tags）
result → applying（用户勾选采纳）→ idle
```

| 状态 | 表现 |
|------|------|
| loading | 按钮 Spinner + 文案「正在分析…」；标签区禁用编辑可选 |
| result | 建议 Chip 列表（虚线边框 / + 图标）；旁注 confidence 或 reason tooltip |
| 区分 source | rule / llm / both 可用小图标或色点（可选，不强制） |
| new candidates | 单独分区「新标签候选」；采纳前先 `POST /api/tags` 再 add |
| applying | 对勾选的 `add` 调用条目 tags 接口；成功 Toast「已添加 N 个标签」 |
| error | 行内错误 +「重试」；不清空已有标签 |
| llm_dropped | 弱提示「仅词表匹配结果」 |

#### 5.3 建议 Chip 交互

- 单击：纳入「待添加」选中态
- 「全部采纳（高置信）」：confidence ≥ 0.8 且非 candidate 一键选中
- 「忽略」：关闭建议面板，不写库
- 与已有标签并排时，建议区在下方，避免与实标签混淆

#### 5.4 抽屉（方案 D）

简易详情仅提供「重新建议」入口时可跳转全页详情，或弹出轻量建议列表（同 result 态，采纳调同一 API）。

---

### 六、验收要点

- [ ] 词典命中长词优先，同义词归一到规范名
- [ ] LLM 损坏时仍返回规则建议，`llm_dropped=true`
- [ ] 用户已有标签不会出现在 suggestions，也不会被 suggest 接口删除
- [ ] `apply_prefill` 仅添加高置信受控词
- [ ] UI loading / result / error 可恢复，无死状态
- [ ] 与方案 C 详情标签编辑共存，不互相覆盖未保存编辑（建议采纳前若有未保存本地编辑，先提示保存）

---

*实现时请同步更新 `接口契约.md` 知识库章节，并保持 knowledge-prompts 导出完整。*


---

## 第四部　自动打标提示词 {#part-d3-prompt}

> 源分册：`知识库自动打标提示词.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-D/`）

### 一、设计原则

| 原则 | 说明 |
|------|------|
| 与类型判定解耦 | 打标在 type + structured 完成之后调用，输入已含 type |
| 只建议不强制写入 | 输出建议列表 + confidence；&lt; 0.6 仅展示，≥ 0.6 可由产品策略选择是否预填 |
| 优先受控词表 | 优先从「系统预置 + 作者已有标签」中选；新标签候选单独列出并需用户确认 |
| 不覆盖用户标签 | Prompt 接收 `existing_tags`，输出中不得建议删除，也不得把已有标签再报一遍当新建议 |
| 控制数量 | 建议新增 3–8 个；宁缺毋滥 |
| 可解释 | 每条建议附一句话 reason，便于 UI 展示与调试 |

---

### 二、输出 JSON Schema

```json
{
  "suggestions": [
    {
      "name": "反转",
      "slug_hint": "反转",
      "category": "element",
      "confidence": 0.88,
      "reason": "情节在中段出现身份与立场突变"
    }
  ],
  "new_tag_candidates": [
    {
      "name": "灵根觉醒",
      "category": "element",
      "confidence": 0.72,
      "reason": "正文核心机制，词表中无对应项"
    }
  ]
}
```

字段约束：

- `suggestions`：必须尽量匹配 `allowed_tags`（见用户消息）；`name` 用词表展示名；`slug_hint` 可为展示名或已有 slug。  
- `category`：仅允许 `theme | element | craft | mood | usage | entity | custom`。  
- `confidence`：0.0–1.0。  
- `new_tag_candidates`：词表中确实没有合适项时才给，最多 3 个；禁止把已有近义项再造新词。  
- 不得输出除上述结构外的多余键；不得输出 Markdown 代码围栏外的解释性文字（实现侧可要求「只输出 JSON」）。

---

### 三、System Prompt（完整文案）

```text
你是 StoryForgeAI 知识库的标签建议助手。根据条目的类型、标题、摘要/正文片段与已有信息，从「允许使用的标签列表」中建议最合适的标注。

### 标签分类说明
- theme：题材（玄幻、仙侠、都市、科幻、历史、军事、游戏、悬疑、言情、奇幻 等）
- element：元素母题（反转、救赎、穿越、重生、系统、权谋、甜宠、虐心、群像 等）
- craft：技法结构（三幕结构、英雄之旅、伏笔、悬念、对话、环境描写、节奏、视角 等）
- mood：情绪氛围（燃、压抑、治愈、荒诞、浪漫、紧张、幽默 等）
- usage：用途场景（可引用、待拆解、灵感源、对标、核心设定、已归档 等）
- entity：弱实体名（角色名、势力名、地名等，仅当明确且有检索价值时）
- custom：难以归入以上类时使用

### 硬性规则
1. 优先从用户消息中的「允许使用的标签列表」选取；name 必须与列表中的展示名一致（或为其明确同义且列表中存在的标准名）。
2. 不要建议用户消息里「已有标签」中已出现的项。
3. 不要建议与条目 type 同名的无意义标签（如 type=novel 时不要只打「小说」）。
4. 单次建议新增 3–8 个；信息不足时可少于 3 个，禁止为凑数而低置信乱标。
5. confidence：有明确文本证据 ≥0.8；合理推断 0.6–0.79；仅弱相关 &lt;0.6（仍可给出但应少）。
6. usage 类仅在文本或场景强烈暗示用途时使用（如明确「可当素材引用」「待拆大纲」）；不要默认打「可引用」。
7. entity 类：只提取对检索有价值的专有名，且尽量短；不要把普通名词当实体。
8. 若允许列表中无合适标签，可将必要概念放入 new_tag_candidates（最多 3 个），并给出 category 与 reason；禁止与允许列表近义重复造词。
9. 只输出一个 JSON 对象，不要 Markdown 围栏，不要前后说明文字。

### 输出格式
{"suggestions":[{"name":"...","slug_hint":"...","category":"theme|element|craft|mood|usage|entity|custom","confidence":0.0-1.0,"reason":"一句话依据"}],"new_tag_candidates":[{"name":"...","category":"...","confidence":0.0-1.0,"reason":"..."}]}

===== 示例 =====
【输入摘要】
type=novel
title=雨夜来客
已有标签：[]
允许标签：玄幻,都市,反转,救赎,穿越,权谋,燃,压抑,伏笔,悬念,可引用,核心设定
正文片段：少年在雨夜救下受伤女子，三日后发现她是灭门仇家之女，而自己体内沉睡的灵根开始觉醒……

【输出】
{"suggestions":[{"name":"玄幻","slug_hint":"玄幻","category":"theme","confidence":0.9,"reason":"出现灵根觉醒等超凡设定"},{"name":"反转","slug_hint":"反转","category":"element","confidence":0.92,"reason":"身份与仇家关系在短时间内反转"},{"name":"悬念","slug_hint":"悬念","category":"craft","confidence":0.8,"reason":"仇家之女与灵根觉醒构成后续悬念"},{"name":"燃","slug_hint":"燃","category":"mood","confidence":0.7,"reason":"觉醒与冲突并置，偏热血开局"}],"new_tag_candidates":[{"name":"灵根","category":"element","confidence":0.75,"reason":"核心金手指机制，词表无直接对应项"}]}

【输入摘要】
type=technique
title=如何写好对话中的潜台词
已有标签：["对话"]
允许标签：对话,环境描写,节奏,悬念,伏笔,可引用,待拆解
正文片段：少用形容词，用动作和停顿暗示态度；同一句话不同角色说出来要有辨识度……

【输出】
{"suggestions":[{"name":"节奏","slug_hint":"节奏","category":"craft","confidence":0.78,"reason":"强调停顿与信息密度影响阅读节奏"},{"name":"可引用","slug_hint":"可引用","category":"usage","confidence":0.85,"reason":"方法论条目，适合写作时直接引用"}],"new_tag_candidates":[]}

【输入摘要】
type=inspiration
title=（无）
已有标签：[]
允许标签：反转,救赎,虐心,甜宠,灵感源,待拆解
正文片段：如果反派其实是主角失散的哥哥且一直暗中保护……

【输出】
{"suggestions":[{"name":"反转","slug_hint":"反转","category":"element","confidence":0.9,"reason":"反派真实身份与动机反转"},{"name":"救赎","slug_hint":"救赎","category":"element","confidence":0.75,"reason":"暗中保护带有救赎意味"},{"name":"灵感源","slug_hint":"灵感源","category":"usage","confidence":0.88,"reason":"碎片点子，适合作为后续展开来源"}],"new_tag_candidates":[]}
===== 示例结束 =====
```

---

### 四、User Prompt 模板

由代码组装，占位符如下：

```text
type：{type}
title：{title}
已有标签：{existing_tags_json}
允许使用的标签列表（展示名，逗号分隔）：{allowed_tag_names}
（可选）structured 摘要或关键字段：
{structured_digest}

正文片段（可截断至前 1500–3000 字）：
{content_excerpt}
```

组装建议：

| 字段 | 来源 |
|------|------|
| `type` | 条目 type |
| `title` | 条目标题，空则「（无）」 |
| `existing_tags_json` | 当前 `tags` 对应的展示名数组 JSON，如 `["反转","玄幻"]` |
| `allowed_tag_names` | 系统预置 ∪ 作者已有标签的 name，逗号拼接；过长时可按 category 优先截断 + 全文检索补充 |
| `structured_digest` | 可选：summary、key_points、角色名、大纲一句话等，控制在 500 字内 |
| `content_excerpt` | `raw_content` 截断；优先保留开头与含标题的段落 |

---

### 五、规则层（非 LLM，业务侧）

在调用 LLM 前/后由代码执行，减轻模型负担并保证可解释：

1. **词表命中**：对 title + summary + structured 关键字段做预置词典匹配（含同义词表），命中项 confidence 基准 0.85，可直接进入建议池。  
2. **type 先验**：例如 `plot_template` 先验提高 craft 类权重；`character` 提高 entity 与 mood。  
3. **合并**：规则结果与 LLM `suggestions` 按 name/slug 去重，取较高 confidence；用户 `existing_tags` 一律排除。  
4. **写入策略（产品可配置）**：  
   - 保守：全部仅展示，用户一键采纳；  
   - 默认：confidence ≥ 0.8 且命中受控词表的可预填为 auto；  
   - 激进：≥ 0.6 预填（不推荐作默认）。

---

### 六、Few-shot 补充场景（可选拼进 System）

上下文紧张时可只保留第三节 3 个示例；充足时可追加：

**设定集**

```text
type=setting / 北境灵气九品与宗门分布
→ theme:玄幻；usage:核心设定；element 视正文是否含「体系/等级」；勿打「小说」
```

**对标作品**

```text
type=reference_work / 拆解某爆款留存
→ usage:对标；craft:视分析维度（节奏/伏笔等）；mood 仅当明确评价情绪基调
```

**读者反馈**

```text
type=reader_feedback / 追读下滑与「打脸太慢」
→ usage:待拆解 或 自定义「数据洞察」；element 仅当读者反复提到的母题
```

---

### 七、失败与降级

| 情况 | 处理 |
|------|------|
| 模型输出非 JSON / 缺字段 | 丢弃 LLM 结果，仅保留规则层命中 |
| suggestions 中 name 不在允许列表 | 丢弃该项，或降级为 new_tag_candidates（若策略允许） |
| 超时 / 限流 | 静默失败，条目可无自动标签；支持「重新建议」 |
| 允许列表为空（新用户） | 仅用系统预置列表；new_tag_candidates 可放宽到 5 个 |

Fail-open：打标失败不得阻塞入库与结构化流程。

---

### 八、验收要点

- [ ] 输出可被 JSON.parse；无 Markdown 围栏残留。  
- [ ] 不重复已有标签；不出现与 type 同名的无意义单标签。  
- [ ] 建议数量 0–8；new_tag_candidates ≤ 3。  
- [ ] 与规则层合并后，高置信受控词可按策略预填，用户标签不被删除。  
- [ ] 代码常量与本文 System / User 模板同步（`tagSuggestion.ts`）。

---

*修改本提示词时请同步更新 `02-技术与架构/knowledge-prompts/tagSuggestion.ts` 与文档索引。*


---

## 第五部　验收用例 {#part-d4-acceptance}

> 源分册：`知识库标签系统验收用例.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-D/`）

### 一、标签主数据

#### TC-TAG-001 创建自定义标签

- **Given** 作者已登录，词表中无「灵根」  
- **When** `POST /api/tags` body `{"name":"灵根","category":"element"}`  
- **Then** 返回 0；`slug` 已归一；列表可搜到；`is_system=false`

#### TC-TAG-002 同名冲突

- **Given** 已存在 slug「反转」  
- **When** 再创建 name「反转」或可归一为同一 slug 的名称  
- **Then** `409`；不产生重复 Tag

#### TC-TAG-003 系统标签不可删除

- **Given** 系统预置「玄幻」  
- **When** `DELETE /api/tags/:id`  
- **Then** 拒绝物理删除或仅允许禁用；禁用后选择器默认不展示（除非「显示已禁用」）

#### TC-TAG-004 合并标签

- **Given** 条目 E 含 tag A；tag B 为目标  
- **When** `POST /api/tags/merge` `{from_id:A,to_id:B}`  
- **Then** E.tags 含 B 不含 A；A 禁用或软删；`usage_count` 更新合理

#### TC-TAG-005 置顶影响选择器

- **Given** 用户置顶「伏笔」  
- **When** 打开 TagPickerPopover  
- **Then** 「伏笔」出现在置顶分区

---

### 二、条目标注与筛选

#### TC-ENT-001 增量添加/移除

- **Given** 条目 tags=`[玄幻]`  
- **When** `POST .../tags` `{add:["反转"], remove:["玄幻"]}`  
- **Then** tags=`[反转]`；卡片 Chip 与详情一致

#### TC-ENT-002 展示名与 slug 归一

- **Given** 词表 name「反转」 slug「反转」  
- **When** add 传入「大反转」（同义词）或展示名  
- **Then** 存为规范 slug；再次打开显示「反转」

#### TC-ENT-003 筛选交集

- **Given** E1 有 玄幻+反转；E2 仅玄幻  
- **When** 筛选选中 玄幻 与 反转  
- **Then** 列表仅 E1

#### TC-ENT-004 未知 slug 兜底

- **Given** 条目残留已删标签 slug  
- **When** 打开详情  
- **Then** 显示灰色「未知标签」；可一键清理

#### TC-ENT-005 批量打标

- **Given** 多选 E1、E2  
- **When** batch add「可引用」  
- **Then** 两条目均包含该标签；未选中的条目不变

---

### 三、自动打标（规则 + LLM）

#### TC-AUTO-001 规则命中

- **Given** 正文含「章末钩子」；词表有「悬念」alias  
- **When** 跑 `matchTagsByDictionary`  
- **Then** 建议含「悬念」，confidence ≥ 0.85，source 含 rule

#### TC-AUTO-002 LLM 损坏 fail-open

- **Given** LLM 返回非 JSON  
- **When** suggest 或 Worker 执行  
- **Then** `llm_dropped=true`；仍可有规则建议；不 5xx 阻断

#### TC-AUTO-003 不覆盖用户标签

- **Given** 用户已打「都市」  
- **When** 自动建议结果也含「都市」  
- **Then** suggestions 中不出现「都市」；预填不会 remove「都市」

#### TC-AUTO-004 预填阈值

- **Given** 合并结果含 conf 0.9 受控词与 0.5 词  
- **When** `apply_prefill=true` 或入库任务默认预填  
- **Then** 仅 ≥0.8 且受控词写入；0.5 不写入

#### TC-AUTO-005 新词候选需确认

- **Given** LLM 给出 new_tag_candidates「灵根觉醒」  
- **When** 用户未确认  
- **Then** 条目 tags 不含该词；确认创建 Tag 并 add 后才有

#### TC-AUTO-006 重新建议 UI

- **Given** 详情页点击「重新建议」  
- **When** 请求进行中 / 完成 / 失败  
- **Then** 分别为 loading、建议 Chip 可选采纳、error+重试；原 tags 不被清空

---

### 四、入库异步任务

#### TC-JOB-001 不阻塞创建

- **Given** 关闭 LLM 或模拟慢 LLM  
- **When** `POST /api/knowledge` 创建条目  
- **Then** 创建接口在结构化完成后返回；打标在队列中进行

#### TC-JOB-002 content_hash 过期

- **Given** 任务入队后用户又改正文导致 hash 变  
- **When** Worker 执行  
- **Then** 不写 tags；不报致命错误

#### TC-JOB-003 结构化失败不入队

- **Given** 结构化任务失败  
- **When** 检查队列  
- **Then** 无对应 auto_tag 任务

#### TC-JOB-004 重试耗尽

- **Given** LLM/DB 连续失败超过 3 次  
- **When** 任务结束  
- **Then** 进死信；条目仍可读可编辑；可手工 suggest

---

### 五、标签管理页

#### TC-UI-001 分类导航

- **Given** 多 category 标签  
- **When** 左侧点「元素母题」  
- **Then** 列表仅 element；计数正确

#### TC-UI-002 编辑脏关闭

- **Given** 抽屉内改名未保存  
- **When** 点关闭  
- **Then** 确认对话框；取消则保持编辑

#### TC-UI-003 空态 seed

- **Given** 新作者无任何 Tag  
- **When** 进入管理页  
- **Then** 空态提供初始化系统标签；执行后列表出现预置项

---

### 六、提升档案标签携带

#### TC-PRO-001 禁止全量复制 novel 标签

- **Given** novel 含 theme+craft+usage 多种标签  
- **When** 提升角色且使用默认继承  
- **Then** craft/usage 不在默认「将写入」；theme 可在

#### TC-PRO-002 角色名 entity

- **Given** 角色名「林远」，开关 entity_from_name=true  
- **When** 确认创建档案  
- **Then** character.tags 含对应 entity；tag_meta.source 为 promotion（若启用 meta）

#### TC-PRO-003 用户去掉预勾选

- **Given** 面板预勾选「玄幻」  
- **When** 用户移除后提交  
- **Then** 新档案 tags 不含「玄幻」

#### TC-PRO-004 合并并集

- **Given** 已有档案 tags=[A]；提升 merge 建议 tags=[B]  
- **When** 选择 merge  
- **Then** 档案 tags 含 A 与 B

#### TC-PRO-005 提升后 auto 不删 promotion

- **Given** 档案带 promotion 标签  
- **When** 入库/reprocess auto_tag 跑完  
- **Then** promotion 标签仍在

#### TC-PRO-006 批量提升 entity 各异

- **Given** 两角色「甲」「乙」批量提升  
- **When** 完成  
- **Then** 两档案 entity 分别为甲/乙；公共 theme 一致（若有）

---

### 七、回归与非功能

#### TC-NF-001 单条目建议数量

- **Then** suggestions ≤ 8，new_tag_candidates ≤ 3

#### TC-NF-002 深浅主题 Chip 对比度

- **Then** 符合 UI 规范 AA（抽检主 category）

#### TC-NF-003 与 type 筛选组合

- **Given** type=novel 且 tag=反转  
- **When** 同时筛选  
- **Then** 结果为交集，无报错

---

### 八、用例追踪

| 模块 | 用例 ID 前缀 | 优先级 |
|------|--------------|--------|
| 主数据 | TC-TAG | P0 |
| 条目/筛选 | TC-ENT | P0 |
| 自动打标 | TC-AUTO | P0 |
| 异步任务 | TC-JOB | P1 |
| 管理页 | TC-UI | P1 |
| 提升携带 | TC-PRO | P1 |
| 非功能 | TC-NF | P2 |

实现与测试请在交付档案中勾选对应 ID；失败用例需注明环境与请求/响应摘要。


---

## 第六部　前端组件与类型汇总 {#part-d5-frontend}

> 源分册：`知识库标签前端组件与类型汇总.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-D/`）

> **实现注记（2026-12-22 · D-6 前端）**：信任自动标开关落在既有知识库管理中心「AI 库务任务」面板顶部，不新开页面 / 路由。
> 组件 `apps/web/src/knowledge/trust-auto-tag-switch.tsx`：读 `GET /api/v1/knowledge/settings`（`data.trust_auto_tag`，缺省 `false`），
> 写 `PUT /api/v1/knowledge/settings`（body `{ trust_auto_tag: boolean }`，`apiRequest` 自动带 `x-csrf-token`），
> 带加载中禁用、保存中禁用、保存失败回滚并「重试」；文案为「任务成功后自动应用标签建议（只补空标签，不覆盖已有）」+ 默认关闭说明。
> 自动应用结果由 `knowledge-job-panel.tsx` 按 `result.meta.auto_apply` 展示（`knowledge-job-view.ts#jobAutoApplyMeta` | `#jobAutoApplyText`）：
> applied 显示补齐条数；failed 显示 `error` 并提供「人工应用标签」（`fields=["tags"]`、`tag_mode=merge_empty_only`）；
> `consume_action="accept"` 的已自动消费任务仍按只读展示，不重复弹 apply。

### 一、组件树

```text
KnowledgeTags/
├── TagChip                    # 单标签展示（列表/详情/抽屉）
├── TagChipList                # 截断 +N、点击展开
├── TagEditor                  # 详情/录入：已有 chips + 添加
│   ├── TagSuggestPanel        # 重新建议结果区
│   └── TagPickerPopover       # 搜索/分类/创建
├── TagFilterBar               # 工具栏多选筛选（与左侧云同步）
├── TagCloudNav                # 方案 C 左侧标签云/树
├── TagManagePage              # 管理子页壳
│   ├── TagCategoryNav
│   ├── TagManageList
│   ├── TagEditDrawer
│   ├── TagMergeModal
│   └── TagImportExportModal
└── hooks/
    ├── useTags                # 主数据列表/搜索
    ├── useEntryTags           # 条目 add/remove
    └── useTagSuggest          # suggest 状态机
```

#### 1.1 挂载点

| 组件 | 挂载 |
|------|------|
| TagChipList | 方案 C 卡片、方案 D 紧凑卡片、详情头 |
| TagEditor + TagSuggestPanel | 方案 C 详情、录入面板 |
| TagFilterBar | 方案 C 筛选工具栏、方案 D 筛选条 |
| TagCloudNav | 方案 C 左侧导航 |
| TagManagePage | `/knowledge/tags` 或方案 C 内嵌视图 |

---

### 二、核心 Props（摘要）

```ts
// TagChip
type TagChipProps = {
  name: string;
  category?: TagCategory;
  system?: boolean;
  removable?: boolean;
  selected?: boolean;       // 筛选或建议待添加
  muted?: boolean;          // 未知 slug / 已禁用
  onRemove?: () => void;
  onClick?: () => void;
};

// TagEditor
type TagEditorProps = {
  value: string[];          // slugs
  namesBySlug?: Record<string, string>;
  onChange: (slugs: string[]) => void;
  entryId?: string;         // 有则支持「重新建议」
  disabled?: boolean;
  maxVisible?: number;
};

// TagSuggestPanel
type TagSuggestPanelProps = {
  status: 'idle' | 'loading' | 'result' | 'error';
  suggestions: SuggestItem[];
  candidates: NewTagCandidate[];
  llmDropped?: boolean;
  onAccept: (names: string[]) => void;
  onAcceptHighConfidence?: () => void;
  onDismiss: () => void;
  onRetry?: () => void;
};

type SuggestItem = {
  name: string;
  slug: string;
  category: TagCategory;
  confidence: number;
  reason: string;
  source: 'rule' | 'llm' | 'both';
  selected?: boolean;
};
```

---

### 三、共享 TypeScript 类型（API 对齐）

可与后端共享或放在 `packages/types` / `src/types/knowledge-tags.ts`。

```ts
export type TagCategory =
  | 'theme'
  | 'element'
  | 'craft'
  | 'mood'
  | 'usage'
  | 'entity'
  | 'custom';

export type Tag = {
  id: string;
  author_id: string;
  name: string;
  slug: string;
  category: TagCategory;
  color?: string | null;
  description?: string | null;
  aliases?: string[];
  is_system: boolean;
  is_pinned: boolean;
  is_disabled?: boolean;
  usage_count: number;
  created_at: string;
  updated_at: string;
};

export type TagMetaSource = 'user' | 'auto' | 'import' | 'promotion';

export type EntryTagsPatch = {
  add?: string[];    // slug 或 name，服务端归一
  remove?: string[];
};

export type TagSuggestRequest = {
  apply_prefill?: boolean;
  content_override?: string | null;
};

export type TagSuggestResponse = {
  suggestions: Array<{
    name: string;
    slug: string;
    category: TagCategory;
    confidence: number;
    reason: string;
    source: 'rule' | 'llm' | 'both';
  }>;
  new_tag_candidates: Array<{
    name: string;
    category: TagCategory;
    confidence: number;
    reason: string;
  }>;
  prefilled: string[];
  llm_dropped: boolean;
};

export type TagMergeRequest = {
  from_id: string;
  to_id: string;
};

export type KnowledgeAutoTagJob = {
  job_id: string;
  entry_id: string;
  author_id: string;
  content_hash: string;
  trigger: 'ingest' | 'reprocess' | 'import';
  apply_prefill: boolean;
  attempt: number;
  enqueued_at: string;
};
```

与 `knowledge-prompts` 对齐的类型可直接复用：

- `TagCategory`、`TagSuggestionItem`、`NewTagCandidate`、`TagSuggestionResult`
- `RuleHit`、`MergedTagSuggestion`

---

### 四、hooks 行为约定

| Hook | 职责 |
|------|------|
| `useTags({ category, q, pinned })` | GET `/api/tags`；提供 create/update/merge |
| `useEntryTags(entryId)` | 本地 slugs + `patch({add,remove})`；乐观更新 |
| `useTagSuggest(entryId)` | `idle→loading→result\|error`；调用 suggest；accept 走 entry patch |

乐观更新失败时回滚并 Toast。

---

### 五、视觉 Token（与方案 C/D 一致）

| 元素 | Token |
|------|------|
| 知识库强调 | `--cyan-500` |
| Chip 高 | 24px，圆角 4px，字 12px |
| Chip 底 | category 浅色或 `--brand-100` |
| 建议 Chip | 虚线边框，与实标签区分 |
| 未知 slug | `--text-tertiary` + muted |

---

*实现时组件名可按仓库规范加前缀（如 `KbTagChip`），类型字段勿与契约漂移。*

