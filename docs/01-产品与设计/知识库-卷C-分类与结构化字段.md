# 知识库 · 卷 C · 分类与结构化字段

> 版本：v1.0 · 状态：**N2 合并卷**（2026-12-21）  
> 项目：StoryForgeAI  
> 类型：业务规则与数据模型（卷 C 单卷权威）  
> 合并策略：**N2** — 本文件为卷 C 唯一正文；历史四文件改为 stub  
> 源分册：条目分类规则 · 结构化字段详细定义 · 可新增类型推荐 · 新类型完整定义  
> **标签软标注**见 [卷 D](./知识库-卷D-标签与自动打标.md)（与 type 互补、不替代）  
> 关联：[体系总览](./知识库体系整合优化总览.md) · [卷册门户](./知识库-卷册门户.md) · [卷 B](./知识库-卷B-强化与边界.md)  
> 追溯：[知识库文档簇-追溯表与后续批次](../03-规划与路线/知识库文档簇-追溯表与后续批次-2026-12-21.md)

---

## 卷册导读

| 部 | 锚点 | 原文件 |
|----|------|--------|
| 第一部 分类规则 | [#part-c1-type](#part-c1-type) | 知识库条目分类规则.md |
| 第二部 structured | [#part-c2-structured](#part-c2-structured) | 知识库结构化字段详细定义.md |
| 第三部 类型推荐 | [#part-c3-suggest](#part-c3-suggest) | 知识库可新增类型推荐.md |
| 第四部 新类型定义 | [#part-c4-newtype](#part-c4-newtype) | 知识库新类型完整定义.md |

### 冲突裁决

1. 代码 + 契约（type 枚举 / structured schema）  
2. **第一部 + 第二部**（已上线权威）  
3. 第三部 / 第四部（扩展建议与定义，非默认已上线全集）  


---

## 第一部　条目分类规则 {#part-c1-type}

> 源分册：`知识库条目分类规则.md`（N2 并入；快照 `_archive/knowledge-cluster/2026-12-21-n2-C/`）

---

### 一、分类总览

知识库条目统一划分为以下类型。录入时系统优先自动判定，用户可手动覆盖。

#### 1.1 核心类型（已落地）

| 类型代码 | 中文名 | 核心定位 | 典型来源 |
|---------|--------|----------|----------|
| `article` | 文章 | 信息性、观点性、报道性文本 | 公众号、博客、新闻、专栏、网文资讯 |
| `paper` | 论文 | 学术研究、严谨论证文本 | 期刊论文、学位论文、研究报告、学术预印本 |
| `novel` | 小说 | 虚构叙事文本 | 网络小说、出版小说、短篇、大纲草稿 |
| `inspiration` | 灵感 | 碎片化、未成型的想法 | 随手笔记、一闪而过的点子、对话摘录 |
| `setting` | 设定集 | 世界观/规则等结构化设定材料 | 设定文档、力量体系、地理志、组织说明 |

#### 1.2 扩展类型（已定义，可按优先级落地）

| 类型代码 | 中文名 | 优先级 | 核心定位 | 典型来源 |
|---------|--------|--------|----------|----------|
| `character` | 角色档案 | P0 | 单个或一组角色的详细设定与弧光 | 人物小传、角色卡、人设文档 |
| `plot_template` | 情节模板 | P0 | 可复用的情节结构与节拍 | 三幕结构、英雄之旅、爽文节拍 |
| `reference_work` | 对标作品 | P1 | 对已有作品的拆解与学习笔记 | 竞品分析、名著拆解、爆款复盘 |
| `technique` | 写作技法 | P1 | 具体可执行的写作方法与示范 | 对话技巧、描写方法、悬念制造 |
| `reader_feedback` | 读者反馈 | P2 | 读者评论与数据洞察 | 评论精选、数据报告、弃坑分析 |
| `timeline` | 时间线 | P2 | 故事或创作相关的时间事件序列 | 大事记、年表、创作日程 |

---

### 二、各类型判定规则

#### 2.1 文章（article）

**判定特征（满足任意 2 项即可倾向判定为文章）：**
- 以传递信息、观点或事实为主，非完整虚构故事
- 存在明确的段落结构与逻辑推进（现象 → 分析 → 结论）
- 包含新闻要素、评论观点、教程步骤或知识科普
- 长度通常中等（500–8000 字常见），无明显章节叙事弧线

**排除特征：**
- 出现完整虚构人物弧光与情节冲突 → 倾向小说
- 出现「研究问题 / 方法 / 结论 / 局限」学术结构 → 倾向论文
- 内容极度碎片、无完整表达 → 倾向灵感
- 以单一角色人设为中心 → 倾向角色档案
- 教授具体写作步骤 → 倾向写作技法

**结构化输出重点：** 分段、核心观点、摘要、标签化要点清单

---

#### 2.2 论文（paper）

**判定特征（满足任意 2 项即可）：**
- 具备学术写作特征：摘要、关键词、引言、方法、结果、讨论、参考文献
- 明确提出研究问题或假设，并给出方法与结论
- 使用学术用语（「本研究」「实验表明」「显著性」「局限性」等）
- 结构严谨，数据或引用支撑观点

**排除特征：**
- 仅为科普转述且无研究过程 → 倾向文章
- 纯虚构叙事 → 倾向小说
- 无论证过程的纯观点输出 → 倾向文章或灵感

**结构化输出重点：** 研究问题、研究方法、核心结论、研究局限、对创作/产品的可落地启发

---

#### 2.3 小说（novel）

**判定特征（满足任意 2 项即可）：**
- 以虚构人物、情节、冲突为主线
- 存在叙事视角、时间线、场景描写
- 有明显的故事推进（开端–发展–高潮–结局或章节结构）
- 包含对话、心理描写、世界观暗示

**排除特征：**
- 纯设定罗列且无情节推进 → 倾向设定集
- 以单一角色详细人设为主、几乎无情节 → 倾向角色档案
- 真实事件报道或评论 → 倾向文章
- 学术论证 → 倾向论文

**结构化输出重点：** 角色、情节脉络、叙事风格、世界观 + **四维大纲**（章节、情节节点、人物关系、故事线）

---

#### 2.4 灵感（inspiration）

**判定特征（满足任意 2 项即可）：**
- 内容碎片化、未完成、口语化或跳跃
- 表达的是「想法」「点子」「突然想到」而非完整文本
- 长度通常较短（< 500 字常见），缺乏完整结构
- 明确标注或语境为灵感记录

**排除特征：**
- 已形成完整段落与逻辑闭环 → 倾向文章
- 具备完整故事或设定体系 → 倾向小说或设定集
- 完整的角色小传 → 倾向角色档案

**结构化输出重点：** 原始文本、基于知识库的补充完善、自动关联（默认最多 3 条）

---

#### 2.5 设定集（setting）

**判定特征（满足任意 2 项即可）：**
- 以「设定」为目的：世界观规则、力量体系、地理、历史、种族、物品、组织等
- 结构偏条目化、列表化或百科式，而非叙事推进
- 用于支撑小说创作，本身不是完整故事
- 常见标题含「设定」「体系」「志」「录」「百科」等

**排除特征：**
- 有完整情节与人物弧光 → 倾向小说
- 以单一角色为中心的人设文档 → 倾向角色档案
- 纯观点或资讯 → 倾向文章
- 学术研究过程 → 倾向论文

**结构化输出重点：** 分段 + 核心要点 + 标签 + 可选设定条目列表

---

#### 2.6 角色档案（character）【扩展】

**判定特征（满足任意 2 项即可）：**
- 以单一或少数角色为描述中心
- 重点在性格、背景、外貌、能力、说话方式、成长弧光
- 包含关系描述，但主体不是完整故事情节
- 常见形式：人物小传、角色卡、人设文档

**排除特征：**
- 有完整情节推进与多场景叙事 → 倾向小说
- 以世界规则、力量体系为主 → 倾向设定集
- 碎片化一句话想法 → 倾向灵感

**结构化输出重点：** 姓名、身份、性格、背景、弧光、对白风格、重要关系、代表性台词

---

#### 2.7 情节模板（plot_template）【扩展】

**判定特征（满足任意 2 项即可）：**
- 描述的是情节结构、节拍、套路、冲突升级路径，而非具体故事
- 可被套用到不同作品（具有抽象性与可复用性）
- 常见词：三幕、英雄之旅、节拍、反转、爽点、节奏

**排除特征：**
- 具体人物 + 具体事件推进 → 倾向小说
- 纯世界观规则 → 倾向设定集
- 写作文笔技巧（如何写对话/描写） → 倾向写作技法

**结构化输出重点：** 模板名称、节拍列表（名称/顺序/叙事任务/目的）、适用题材、冲突模式

---

#### 2.8 对标作品（reference_work）【扩展】

**判定特征：**
- 主体是对另一部已有作品（小说/影视/游戏）的分析、拆解、优缺点总结
- 目的是学习或对标，而非讲述新故事
- 常见词：拆解、复盘、对标、学习、为什么火、节奏分析

**排除特征：**
- 作品原文或大量引用原文叙事 → 倾向小说
- 纯技法教学无具体作品 → 倾向写作技法

**结构化输出重点：** 作品名、题材、优点、不足、值得学习的手法、可落地启发

---

#### 2.9 写作技法（technique）【扩展】

**判定特征：**
- 核心是「如何写」的具体方法、步骤、示范
- 可直接指导某一类段落或技巧的练习
- 常见：对话技巧、环境描写、悬念制造、文笔节奏

**排除特征：**
- 宏观结构套路 → 倾向情节模板
- 一般观点或资讯文章 → 倾向文章

**结构化输出重点：** 技法名称、说明、可执行步骤、正反示例、常见错误、适用场景

---

#### 2.10 读者反馈（reader_feedback）【扩展】

**判定特征：** 来源为读者评论汇总、数据报告、追更/弃坑分析。  
**结构化输出重点：** 来源、正面点、负面点、数据洞察、对作者的改进建议

#### 2.11 时间线（timeline）【扩展】

**判定特征：** 以时间顺序排列的事件序列（故事内或创作相关）。  
**结构化输出重点：** 标题、事件列表（时间/顺序 + 事件描述 + 重要程度）、范围（故事世界/创作/其他）

---

### 三、自动识别与人工覆盖规则

#### 3.1 自动识别优先级

1. 用户手动指定类型 → **最高优先级**，直接采用
2. 系统 LLM 自动判定（返回类型 + 置信度）
3. 置信度 ≥ 0.75 → 直接采用自动结果
4. 置信度 0.5–0.75 → 弹出确认框，展示推荐类型与理由，允许用户修改
5. 置信度 < 0.5 或无法判定 → 强制用户手动选择

#### 3.2 边界情况处理

| 情况 | 处理规则 |
|------|----------|
| 小说中夹杂大量设定 | 整体仍判定为 `novel`，设定部分在结构化中提取到「世界观设定」 |
| 小说中详细描写单一角色 | 若主体仍是叙事 → `novel`；若几乎无人设外的情节 → `character` |
| 设定集中的人物小传 | 若以角色为中心且无世界规则主体 → `character`；否则保持 `setting` |
| 情节结构说明 + 少量例子 | 倾向 `plot_template` |
| 对某作品的技法分析 | 若以作品拆解为主 → `reference_work`；若以方法教学为主 → `technique` |
| 灵感后续被扩充成完整文章/角色档案 | 允许用户修改类型，系统保留原关联关系 |
| 多类型混合文本 | 以「主要表达目的」为准；无法判断时由用户指定 |

#### 3.3 类型变更规则

- 允许随时修改类型
- 修改类型后，系统应重新触发对应结构化拆分（或提示用户是否重新拆分）
- 原有关联关系与标签默认保留，可由用户清理

---

### 四、分类使用原则

1. **目的导向**：分类服务于「后续如何被创作使用」，而非单纯文本形式。
2. **宁可确认，不可误判**：低置信度必须让用户确认，避免错误结构化。
3. **结构化差异化**：不同类型必须走不同的拆分模板，禁止一刀切。
4. **可追溯**：每条条目记录最终类型来源（`auto` / `manual` / `user_override`）。
5. **检索友好**：类型作为一级筛选维度，必须稳定、可枚举；新增类型需先修订本文档。
6. **扩展克制**：优先落地 P0（character、plot_template），其余按用户反馈与开发带宽推进。

---

### 五、禁止事项

- 禁止新增未在本文档定义的类型（需先修订本规则再上线）
- 禁止将不同核心类型混用同一结构化模板
- 禁止在自动识别失败时静默默认某一类型
- 禁止删除已有类型（仅可标记废弃并迁移）

---

### 六、修订记录

| 版本 | 日期 | 变更说明 |
|------|------|----------|
| v1.0 | 2026-11-25 | 初版：定义五类条目判定特征、边界处理、自动识别与人工覆盖规则 |
| v1.1 | 2026-11-25 | 整合扩展类型：character、plot_template、reference_work、technique、reader_feedback、timeline；补充对应判定与边界规则 |

---

*本规则为知识库条目分类的唯一权威口径。系统实现、提示词设计、前端类型选择器均须与此保持一致。*


---

## 第二部　结构化字段详细定义 {#part-c2-structured}

> 源分册：`知识库结构化字段详细定义.md`（N2 并入；快照 `_archive/knowledge-cluster/2026-12-21-n2-C/`）

### 一、通用条目字段（所有类型共享）

| 字段名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `id` | string (UUID) | 是 | 条目唯一标识 |
| `author_id` | string (UUID) | 是 | 归属作者 |
| `type` | enum | 是 | 见下方完整枚举 |
| `title` | string (≤200) | 是 | 标题 |
| `source` | enum | 是 | `paste` \| `upload` \| `ocr` \| `manual` \| `import` |
| `raw_content` | text | 是 | 原始全文（Markdown 友好） |
| `structured` | object | 是 | **按类型不同的结构化结果** |
| `tags` | string[] | 否 | 用户或系统生成的标签 |
| `links` | string[] | 否 | 关联的其他条目 id 列表 |
| `content_hash` | string (sha256) | 是 | 原文内容哈希，用于查重 |
| `created_at` | datetime | 是 | 创建时间 |
| `updated_at` | datetime | 是 | 最后更新时间 |

**type 完整枚举：**  
`article` \| `paper` \| `novel` \| `inspiration` \| `setting` \| `character` \| `plot_template` \| `reference_work` \| `technique` \| `reader_feedback` \| `timeline`

`structured` 为 **JSONB**，结构随 `type` 变化。

---

### 二、文章（article）

```ts
interface ArticleStructured {
  paragraphs: Paragraph[];
  key_points: string[];         // 3–8 条
  summary: string;              // 100–300 字
  tag_list: string[];
}
interface Paragraph {
  order: number;
  content: string;
  summary?: string;
}
```

---

### 三、论文（paper）

```ts
interface PaperStructured {
  research_question: string;
  research_method: string;
  core_conclusion: string;
  limitation: string;
  design_insight: string;       // 对创作/产品的可落地启发
}
```

---

### 四、小说（novel）

```ts
interface NovelStructured {
  characters: Character[];
  plot_lines: PlotLine[];
  narrative_style: string[];
  world_setting: string;
  outline: NovelOutline;        // 拆文后自动生成
}
interface Character {
  name: string;
  description: string;
  relationships?: string[];
}
interface PlotLine {
  type: "main" | "branch" | "hidden";
  summary: string;
  key_events?: string[];
}
interface NovelOutline {
  chapters: { title: string; summary?: string; order: number; level?: number }[];
  plot_nodes: { id: string; label: string; type: "main" | "branch" | "turn"; description?: string }[];
  character_relations: { a: string; b: string; relation: string; camp?: string }[];
  core_storylines: { main: string; branches?: string[]; hidden?: string[] };
}
```

---

### 五、灵感（inspiration）

```ts
interface InspirationStructured {
  raw_text: string;
  enriched_text: string;
  related_ids: string[];        // 默认最多 3 条自动关联
}
```

---

### 六、设定集（setting）

```ts
interface SettingStructured {
  paragraphs: Paragraph[];
  key_points: string[];
  summary: string;
  tag_list: string[];
  setting_items?: { name: string; content: string; category?: string }[];
}
```

---

### 七、角色档案（character）【扩展】

**用途**：支撑角色 Agent、角色版图与对话生成，聚焦「人」本身。独立 `character` 条目为角色的权威数据源；小说拆文中的 `characters[]` 仅为文本内快照。

**权威依据**：[角色档案字段设计深入探讨](./角色档案-卷R1-方向与字段.md#part-r1-fields)

```ts
interface CharacterStructured {
  name: string;                          // 主角色名（P0 必填）
  aliases?: string[];                    // 别名/绰号（P2）
  identity: string;                      // 一句话身份定位（P0 必填）
  personality: string[];                 // 性格关键词或短句，建议 3–8 条（P0 必填）
  background: string;                    // 背景故事摘要，建议 100–400 字（P0 必填）
  appearance?: string;                   // 外貌（P2）
  abilities?: string[];                  // 能力/特长（P1）
  arc?: string;                          // 人物弧光：成长/堕落路径（P1）
  speech_style?: string;                 // 对白风格与用词习惯，对 Agent 极重要（P1）
  relationships: {                       // P0 必填，允许空数组
    target: string;                      // 对方名称（允许尚未建档的字符串）
    relation: string;                    // 关系说明
  }[];
  key_quotes?: string[];                 // 代表性台词，建议 ≤5 条（P2）
  notes?: string;                        // 其他补充（P2）
}
```

| 优先级 | 字段 | 必填 | 说明 |
|--------|------|------|------|
| **P0** | `name` | 是 | 主角色姓名；检索与版图主标识 |
| **P0** | `identity` | 是 | 一句话身份，列表/版图/Agent 第一眼定位 |
| **P0** | `personality` | 是 | 数组，3–8 条为宜；便于 Agent 约束与筛选 |
| **P0** | `background` | 是 | 过去已发生的背景摘要；与 arc 区分 |
| **P0** | `relationships` | 是 | 可为空数组；`target` 用字符串，降低冷启动成本 |
| **P1** | `speech_style` | 否 | 对角色 Agent 生成对话约束最直接 |
| **P1** | `arc` | 否 | 人物变化路径（成长/堕落） |
| **P1** | `abilities` | 否 | 该角色具体能力；体系规则仍归 setting |
| **P2** | `appearance` / `aliases` / `key_quotes` / `notes` | 否 | 按题材与作者习惯补全 |

**设计约束（正式口径）**：
- `relationships.target` 使用字符串而非强制 entry id，允许对方尚未建档；后续可通过对齐工具回写 `target_id`。
- 创建档案时产品可仅强制 P0；P1/P2 用完整度引导逐步补全。
- 禁止编造原文未出现的能力、关系或台词。
- 同一角色的小说内快照与独立档案并存时，Agent 与角色版图**优先读独立 character 条目**。

---

### 八、情节模板（plot_template）【扩展】

**用途**：可复用的结构与节拍，直接服务大纲与剧情推衍。

```ts
interface PlotTemplateStructured {
  structure_name: string;                // 模板名称
  description: string;
  beats: {
    name: string;
    order: number;
    description: string;                 // 该节拍的叙事任务
    purpose?: string;                    // 目的（悬念/爽感/转折等）
  }[];
  applicable_genres?: string[];
  conflict_pattern?: string;
  example_usage?: string;
}
```

| 字段 | 必填 | 说明 |
|------|------|------|
| `structure_name` | 是 | 如「英雄之旅」「爽文经典节拍」 |
| `description` | 是 | 整体说明 |
| `beats` | 是 | 至少 1 个节拍 |
| 其余 | 否 | — |

---

### 九、对标作品（reference_work）【扩展】

```ts
interface ReferenceWorkStructured {
  work_title: string;                    // 被分析作品名
  genre?: string[];
  strengths: string[];                   // 优点
  weaknesses: string[];                  // 不足
  key_techniques: string[];              // 值得学习的手法
  takeaways: string[];                   // 可落地启发
  target_audience?: string;
  notes?: string;
}
```

`work_title`、`strengths`、`weaknesses`、`takeaways` 建议至少各有实质内容。

---

### 十、写作技法（technique）【扩展】

```ts
interface TechniqueStructured {
  technique_name: string;
  description: string;
  steps: string[];                       // 可执行步骤
  examples: string[];                    // 正反示例
  common_mistakes: string[];             // 常见错误
  applicable_scenes?: string[];
}
```

---

### 十一、读者反馈（reader_feedback）【扩展】

```ts
interface ReaderFeedbackStructured {
  source: string;                        // 来源说明
  positive_points: string[];
  negative_points: string[];
  data_insights?: string[];
  action_suggestions: string[];          // 对作者的改进建议
}
```

---

### 十二、时间线（timeline）【扩展】

```ts
interface TimelineStructured {
  title: string;
  events: {
    date_or_order: string;
    event: string;
    importance?: "high" | "medium" | "low";
  }[];
  scope: "story_world" | "creation" | "other";
}
```

---

### 十三、字段通用约束与处理规则

1. **空值处理**：必填字段结构化失败时降级为仅保存 `raw_content` + 类型；空集合用 `[]`，不用 `null`。
2. **长度建议**：摘要 100–300 字，单条观点/要点 ≤ 100 字为宜；超长内容保留在 `raw_content`。
3. **可编辑性**：所有结构化字段支持事后编辑，编辑后更新 `updated_at`。
4. **类型变更**：修改 `type` 后提示是否重新生成 `structured`。
5. **与顶层字段关系**：`tags` 可由各类型的 `tag_list` 初始化；inspiration 的 `related_ids` 与顶层 `links` 保持同步。
6. **版本兼容**：新增字段向后兼容；禁止随意删除或重命名已有字段。

---

### 十四、前端渲染建议

| 类型 | 推荐展示形式 |
|------|--------------|
| article | 分段列表 + 观点卡片 + 摘要折叠 |
| paper | 五要素知识卡片 |
| novel | 角色列表 + 情节脉络 + 可折叠四维大纲树 |
| inspiration | 原始 vs 完善对比 + 关联链接 |
| setting | 分段 + 要点 + 可选设定条目表格 |
| character | 人设卡片（identity 置顶）+ personality 标签 + 关系列表 + speech_style/arc 折叠区 + 台词；展示完整度（P0/P1 填充率） |
| plot_template | 节拍时间轴或有序列表 + 适用题材标签 |
| reference_work | 优缺点对照 + 启发清单 |
| technique | 步骤列表 + 正反示例 + 常见错误 |
| reader_feedback | 正负点分栏 + 行动建议 |
| timeline | 纵向时间轴 |

存储：`structured` 使用 PostgreSQL `jsonb`。

---

### 十五、修订记录

| 版本 | 日期 | 变更说明 |
|------|------|----------|
| v1.0 | 2026-11-25 | 初版：五种类型的 structured 字段 |
| v1.1 | 2026-11-25 | 整合扩展类型：character、plot_template、reference_work、technique、reader_feedback、timeline；更新 type 枚举与渲染建议 |
| v1.2 | 2026-11-25 | 回写角色档案字段设计结论：P0/P1/P2 优先级、relationships 字符串 target、权威源原则与渲染完整度 |

---

*本定义是知识库结构化能力的数据契约。LLM 拆分提示词、API Schema、前端表单与展示组件均应以此为准。*


---

## 第三部　可新增类型推荐 {#part-c3-suggest}

> 源分册：`知识库可新增类型推荐.md`（N2 并入；快照 `_archive/knowledge-cluster/2026-12-21-n2-C/`）

### 一、现有类型覆盖评估

| 现有类型 | 主要解决的问题 | 覆盖缺口 |
|----------|----------------|----------|
| article | 观点、资讯、技巧文章 | 偏「输入」素材 |
| paper | 学术研究与启发 | 使用频率相对较低 |
| novel | 完整/片段虚构叙事 | 已较强 |
| inspiration | 碎片点子 | 已较强 |
| setting | 世界观与规则设定 | 已较强 |

**主要缺口**：  
- 角色相关的深度材料（人物小传、关系网之外的「角色档案」）  
- 情节/结构模板与节拍参考  
- 对标作品的拆解与竞品分析  
- 写作技法与风格参考（比普通 article 更聚焦）  
- 读者反馈与数据洞察

---

### 二、推荐新增类型（按优先级）

#### 优先级 P0（强烈建议考虑）

##### 1. `character`（角色档案）

| 项 | 说明 |
|----|------|
| **定位** | 专门存放单个或一组角色的详细设定、背景、弧光、对白风格等 |
| **与现有区别** | setting 偏世界观规则；novel 是叙事文本；character 聚焦「人」本身 |
| **典型来源** | 人物小传、角色卡、对白样本、成长弧线笔记 |
| **结构化建议** | name、identity、personality、background、arc、speech_style、relationships、key_quotes[] |
| **创作价值** | 直接支撑角色 Agent、角色版图、对话生成，复用率极高 |
| **判定特征** | 以单一/少数角色为中心，描述性格、经历、关系、说话方式，而非完整故事或世界规则 |

**推荐理由**：小说创作中「角色」是高频核心资产，单独成类能显著提升引用与 Agent 注入效率。

---

##### 2. `plot_template`（情节模板 / 节拍参考）

| 项 | 说明 |
|----|------|
| **定位** | 可复用的情节结构、节拍表、套路模板、冲突升级路径 |
| **与现有区别** | novel 是具体故事；plot_template 是抽象可套用的结构 |
| **典型来源** | 三幕结构、英雄之旅、爽文节拍、反转设计笔记 |
| **结构化建议** | structure_name、beats[]（name + description + purpose）、applicable_genres[]、example_usage |
| **创作价值** | 写大纲、推衍剧情时直接调用，降低结构重复劳动 |
| **判定特征** | 描述的是「结构/节奏/套路」，而非具体人物事件 |

**推荐理由**：与现有「剧情树」「推衍」功能天然互补，是结构化创作的重要素材。

---

#### 优先级 P1（有明显价值，可排期）

##### 3. `reference_work`（对标作品 / 拆解）

| 项 | 说明 |
|----|------|
| **定位** | 对已有小说/影视的结构化拆解（优缺点、节奏、人设、套路分析） |
| **与现有区别** | novel 是作品本身；reference_work 是对作品的分析与学习笔记 |
| **典型来源** | 竞品分析、名著拆解、爆款复盘 |
| **结构化建议** | work_title、genre、strengths[]、weaknesses[]、key_techniques[]、takeaways[] |
| **创作价值** | 帮助作者「站在巨人肩膀上」，避免重复踩坑 |
| **判定特征** | 主体是对另一部作品的评价、拆解或学习总结 |

---

##### 4. `technique`（写作技法）

| 项 | 说明 |
|----|------|
| **定位** | 具体可执行的写作技巧、修辞、叙事手法、文笔示范 |
| **与现有区别** | article 范围更广；technique 更聚焦「怎么写」的可操作方法 |
| **典型来源** | 文笔练习、对话技巧、环境描写方法、悬念制造 |
| **结构化建议** | technique_name、description、steps[]、examples[]、common_mistakes[] |
| **创作价值** | 写作过程中可快速调用「如何写好某一段」 |
| **判定特征** | 核心是教授或示范一种具体写作方法 |

---

#### 优先级 P2（可选，视用户反馈）

##### 5. `reader_feedback`（读者反馈与数据）

| 项 | 说明 |
|----|------|
| **定位** | 读者评论精选、数据洞察、追更点/弃坑点分析 |
| **价值** | 帮助作者理解市场与读者心理 |
| **判定特征** | 来源为评论、数据报告或读者反馈汇总 |
| **注意** | 需考虑隐私与版权，建议仅支持作者自己导入的反馈 |

##### 6. `timeline` / `chronicle`（时间线 / 大事记）

| 项 | 说明 |
|----|------|
| **定位** | 故事世界或现实创作相关的时间线事件 |
| **价值** | 辅助长篇连载的时间一致性管理 |
| **与 setting 关系** | 可视为 setting 的子类，也可独立以获得更好时间轴展示 |

---

### 三、不建议新增的类型（及原因）

| 候选 | 不建议原因 |
|------|------------|
| `dialogue`（纯对话） | 可归入 character 或 novel 片段，单独成类收益低 |
| `outline`（大纲） | 小说类型已包含 outline 字段，重复 |
| `prompt`（提示词） | 属于工具配置，不宜进入知识库主分类 |
| `image` / `media` | 当前知识库以文本为核心，媒体适合另建资源库 |
| 过细的流派类型（玄幻设定、都市设定…） | 应用标签解决，而非增加 type |

---

### 四、扩展原则建议

1. **克制新增**：每增加一个 type，都要同步完成判定规则、结构化字段、前端渲染模板、提示词、测试用例。成本不低。
2. **优先高频刚需**：角色档案与情节模板对「边写边用」场景价值最高。
3. **用标签补充细节**：流派、视角、时代等用 `tags` 解决，避免 type 爆炸。
4. **可逆性**：新类型上线后应支持「迁移到已有类型」的工具，防止历史数据僵化。
5. **与现有模块联动**：新类型最好能直接服务角色 Agent、剧情树、推衍或写作工作台，而不是孤立存在。

---

### 五、推荐落地路径

| 阶段 | 动作 |
|------|------|
| 短期 | 保持现有五类稳定，收集用户真实分类痛点 |
| 中期 | 优先评估并落地 **character（角色档案）** |
| 后续 | 根据使用数据决定是否增加 plot_template 与 reference_work |
| 长期 | 再考虑 technique 等更细分类型 |

---

### 六、结论

**最值得增加的两个新类型**：

1. **`character`（角色档案）** — 与产品核心（角色 Agent、角色版图）契合度最高  
2. **`plot_template`（情节模板）** — 直接提升大纲与推衍效率  

其余类型可按实际用户反馈与开发带宽再决定。

---

*本文档为产品建议，不构成立即实施承诺。若确认新增某一类型，需同步更新分类规则、结构化字段定义与提示词。*


---

## 第四部　新类型完整定义 {#part-c4-newtype}

> 源分册：`知识库新类型完整定义.md`（N2 并入；快照 `_archive/knowledge-cluster/2026-12-21-n2-C/`）

### 一、类型总览（新增）

| 类型代码 | 中文名 | 优先级 | 核心定位 |
|----------|--------|--------|----------|
| `character` | 角色档案 | P0 | 单个或一组角色的详细设定与弧光 |
| `plot_template` | 情节模板 | P0 | 可复用的情节结构与节拍 |
| `reference_work` | 对标作品 | P1 | 对已有作品的拆解与学习笔记 |
| `technique` | 写作技法 | P1 | 具体可执行的写作方法与示范 |
| `reader_feedback` | 读者反馈 | P2 | 读者评论与数据洞察 |
| `timeline` | 时间线 | P2 | 故事或创作相关的时间事件序列 |

---

### 二、character（角色档案）

#### 2.1 判定规则

**判定特征（满足任意 2 项即可倾向判定为 character）：**
- 以单一或少数角色为描述中心
- 重点在性格、背景、外貌、能力、说话方式、成长弧光
- 包含关系描述，但主体不是完整故事情节
- 常见形式：人物小传、角色卡、人设文档

**排除特征：**
- 有完整情节推进与多场景叙事 → 倾向 `novel`
- 以世界规则、力量体系为主 → 倾向 `setting`
- 碎片化一句话想法 → 倾向 `inspiration`

#### 2.2 结构化字段

```ts
interface CharacterStructured {
  name: string;                          // 主角色名（必填）
  aliases?: string[];                    // 别名/绰号
  identity: string;                      // 身份定位（一句话）
  personality: string[];                 // 性格关键词或描述
  background: string;                    // 背景故事摘要
  appearance?: string;                   // 外貌
  abilities?: string[];                  // 能力/特长
  arc?: string;                          // 人物弧光（成长/堕落路径）
  speech_style?: string;                 // 对白风格与用词习惯
  relationships: RelationItem[];         // 重要关系
  key_quotes?: string[];                 // 代表性台词
  notes?: string;                        // 其他补充
}

interface RelationItem {
  target: string;                        // 对方名称
  relation: string;                      // 关系类型与说明
}
```

| 字段 | 必填 | 说明 |
|------|------|------|
| `name` | 是 | 主角色姓名 |
| `identity` | 是 | 一句话身份定位 |
| `personality` | 是 | 性格要点 |
| `background` | 是 | 背景摘要 |
| `relationships` | 是 | 可为空数组 |
| 其余 | 否 | 按原文丰富程度填充 |

#### 2.3 Few-shot 判定示例

```text
【示例】
正文：林远，表面是青云城普通少年，实则拥有上古玄天体。性格坚毅隐忍，不善言辞，但对认定的人极度护短。幼时父母被神秘势力所杀……对白习惯用短句，很少比喻。
输出：
{"type":"character","confidence":0.94,"reason":"以单一角色为中心，描述性格、背景、能力与说话方式，非完整叙事"}
```

#### 2.4 Few-shot 结构化提示词（核心部分）

```text
你是角色档案结构化助手。请从文本中提取角色信息，输出严格 JSON。

输出格式：
{
  "name": "主角色名",
  "aliases": ["别名"],
  "identity": "一句话身份",
  "personality": ["性格1", "性格2"],
  "background": "背景摘要",
  "appearance": "外貌（可选）",
  "abilities": ["能力1"],
  "arc": "人物弧光（可选）",
  "speech_style": "对白风格（可选）",
  "relationships": [{"target":"对方","relation":"关系说明"}],
  "key_quotes": ["代表性台词"],
  "notes": "其他补充"
}

规则：只提取原文明确信息，不编造；主角色不明确时取最核心的一个。

===== 示例 =====
输入：苏晚，前朝公主，现隐姓埋名。外表柔弱实则心机深沉，说话总是温和却暗藏机锋。与燕王有婚约却暗中调查灭门真相。
输出：
{
  "name": "苏晚",
  "identity": "前朝公主，现隐姓埋名",
  "personality": ["外表柔弱", "心机深沉", "温和却暗藏机锋"],
  "background": "前朝公主，灭门后隐姓埋名，暗中调查真相",
  "speech_style": "温和却暗藏机锋",
  "relationships": [{"target":"燕王","relation":"有婚约，实则利用其身份调查"}],
  "key_quotes": [],
  "notes": ""
}
===== 示例结束 =====

现在处理：
{raw_content}
```

---

### 三、plot_template（情节模板）

#### 3.1 判定规则

**判定特征（满足任意 2 项即可）：**
- 描述的是情节结构、节拍、套路、冲突升级路径，而非具体故事
- 可被套用到不同作品（具有抽象性与可复用性）
- 常见词：三幕、英雄之旅、节拍、反转、爽点、节奏

**排除特征：**
- 具体人物 + 具体事件推进 → `novel`
- 纯世界观规则 → `setting`
- 写作文笔技巧 → `technique`

#### 3.2 结构化字段

```ts
interface PlotTemplateStructured {
  structure_name: string;                // 模板名称（如「英雄之旅」「爽文节拍」）
  description: string;                   // 整体说明
  beats: Beat[];                         // 节拍列表
  applicable_genres?: string[];          // 适用题材
  conflict_pattern?: string;             // 冲突模式摘要
  example_usage?: string;                // 使用示例或注意事项
}

interface Beat {
  name: string;                          // 节拍名称
  order: number;
  description: string;                   // 该节拍要完成的叙事任务
  purpose?: string;                      // 目的（制造悬念/释放情绪等）
}
```

#### 3.3 Few-shot 判定示例

```text
【示例】
正文：经典三幕结构：第一幕建立日常与激励事件；第二幕对抗升级与中点转折；第三幕高潮与解决。适用于大多数商业故事。
输出：
{"type":"plot_template","confidence":0.95,"reason":"描述抽象可复用的情节结构，而非具体故事"}
```

#### 3.4 Few-shot 结构化提示词（核心）

```text
你是情节模板结构化助手。请提取可复用的结构信息，输出严格 JSON。

输出格式：
{
  "structure_name": "模板名称",
  "description": "整体说明",
  "beats": [
    {"name":"节拍名","order":1,"description":"叙事任务","purpose":"目的"}
  ],
  "applicable_genres": ["玄幻","都市"],
  "conflict_pattern": "冲突模式摘要",
  "example_usage": "使用注意"
}

===== 示例 =====
输入：爽文常见节拍——装逼遭打、证明实力、打脸反派、获得认可、埋下更大危机。
输出：
{
  "structure_name": "爽文经典节拍",
  "description": "通过反复「被压制→反转打脸」制造阅读快感",
  "beats": [
    {"name":"装逼遭打","order":1,"description":"主角被轻视或羞辱","purpose":"积累情绪"},
    {"name":"证明实力","order":2,"description":"展现隐藏能力或底牌","purpose":"反转"},
    {"name":"打脸反派","order":3,"description":"当众击败或羞辱对方","purpose":"释放爽感"},
    {"name":"获得认可","order":4,"description":"旁人态度转变","purpose":"巩固地位"},
    {"name":"埋下更大危机","order":5,"description":"引出更强敌人或隐患","purpose":"保持追更"}
  ],
  "applicable_genres": ["玄幻","都市","系统"],
  "conflict_pattern": "弱→强的反复打脸循环",
  "example_usage": "单节拍不宜过长，打脸后需快速进入下一危机"
}
===== 示例结束 =====

现在处理：
{raw_content}
```

---

### 四、reference_work（对标作品）

#### 4.1 判定规则

**判定特征：**
- 主体是对另一部已有作品（小说/影视/游戏）的分析、拆解、优缺点总结
- 目的是学习或对标，而非讲述新故事
- 常见词：拆解、复盘、对标、学习、为什么火、节奏分析

**排除特征：**
- 作品原文或大量引用原文叙事 → `novel`
- 纯技法教学无具体作品 → `technique`

#### 4.2 结构化字段

```ts
interface ReferenceWorkStructured {
  work_title: string;                    // 被分析作品名
  genre?: string[];                      // 题材
  strengths: string[];                   // 优点
  weaknesses: string[];                  // 不足
  key_techniques: string[];              // 值得学习的手法
  takeaways: string[];                   // 可落地的创作启发
  target_audience?: string;              // 目标读者
  notes?: string;
}
```

#### 4.3 Few-shot 判定 + 结构化要点

判定示例：
```text
正文：分析《诡秘之主》为什么能做到长期追更：信息差控制极好，每卷都有明确阶段目标……
输出：{"type":"reference_work","confidence":0.92,"reason":"对已有作品进行结构化拆解与学习总结"}
```

结构化提示词核心字段要求：`work_title` 必填；`strengths` / `weaknesses` / `takeaways` 至少各有 1 条。

---

### 五、technique（写作技法）

#### 5.1 判定规则

**判定特征：**
- 核心是「如何写」的具体方法、步骤、示范
- 可直接指导某一类段落或技巧的练习
- 常见：对话技巧、环境描写、悬念制造、文笔节奏

**排除特征：**
- 宏观结构套路 → `plot_template`
- 一般观点文章 → `article`

#### 5.2 结构化字段

```ts
interface TechniqueStructured {
  technique_name: string;                // 技法名称
  description: string;                   // 说明
  steps: string[];                       // 可执行步骤
  examples: string[];                    // 正反示例
  common_mistakes: string[];             // 常见错误
  applicable_scenes?: string[];          // 适用场景
}
```

#### 5.3 Few-shot 要点

判定示例：
```text
正文：如何写好对话——少用形容词，多用动作与潜台词；每人说话要有辨识度……
输出：{"type":"technique","confidence":0.93,"reason":"教授具体可执行的写作方法"}
```

---

### 六、reader_feedback（读者反馈）与 timeline（时间线）

#### 6.1 reader_feedback

**判定**：来源为读者评论汇总、数据报告、追更/弃坑分析。  
**结构化建议**：
```ts
{
  source: string;                        // 来源说明
  positive_points: string[];             // 读者喜欢的点
  negative_points: string[];             // 弃坑或槽点
  data_insights?: string[];              // 数据洞察
  action_suggestions: string[];          // 对作者的改进建议
}
```

#### 6.2 timeline

**判定**：以时间顺序排列的事件序列（故事内或创作相关）。  
**结构化建议**：
```ts
{
  title: string;
  events: [
    { date_or_order: string; event: string; importance?: "high"|"medium"|"low" }
  ];
  scope: "story_world" | "creation" | "other";
}
```

---

### 七、统一判定提示词（含新类型的完整版）

将原有五类 + 新类型合并后的类型列表更新为：

```text
可选类型：
- article：文章
- paper：论文
- novel：小说
- inspiration：灵感
- setting：设定集
- character：角色档案（以单一/少数角色为中心的人设与弧光）
- plot_template：情节模板（可复用的结构与节拍）
- reference_work：对标作品（对已有作品的拆解与学习）
- technique：写作技法（具体可执行的写作方法）
- reader_feedback：读者反馈
- timeline：时间线
```

判定时仍遵循「主要表达目的优先」原则，低置信度弹出人工确认。

---

### 八、落地建议

1. **先上 P0**：`character` 与 `plot_template`，与现有角色版图、剧情树联动价值最高。
2. **同步工作**：每上一个新类型，必须同步更新：
   - 分类规则文档
   - 结构化字段定义
   - 判定 + 拆分提示词（含 Few-shot）
   - 前端类型选择器与详情渲染模板
   - 测试用例
3. **数据迁移**：提供「将旧 setting/novel 中的角色向 character 迁移」的辅助工具（可选）。
4. **标签补充**：新类型内部仍用 tags 区分细类（如 character 的「主角/反派/配角」）。

---

### 九、修订记录

| 版本 | 日期 | 变更说明 |
|------|------|----------|
| v1.0 | 2026-11-25 | 初版：补全 6 个推荐新类型的判定规则、结构化字段与核心 Few-shot 提示词 |

---

*确认采用某一类型后，请将对应章节正式并入《知识库条目分类规则》与《知识库结构化字段详细定义》，并更新提示词生产版本。*

