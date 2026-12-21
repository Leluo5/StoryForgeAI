# 工作台壳层 · 卷 UI3 · 设置与视觉

> 版本：v1.0 · 状态：**N2 合并卷**（2026-12-21）  
> 簇：工作台壳层 / 导航与面板  
> 源分册：功能常量与设置面板 · 强调色与导航栏底色  
> 全站 UI 规范仍见 [UI设计规范](./UI设计规范.md) / [UI设计方案](./UI设计方案.md)（未并入本簇）  
> 门户：[工作台壳层-卷册门户](./工作台壳层-卷册门户.md)

---

## 卷册导读

| 部 | 锚点 | 原文件 |
|----|------|--------|
| 第一部 常量与设置 | [#part-ui3-settings](#part-ui3-settings) | 功能常量与设置面板设计.md |
| 第二部 强调色与导航栏 | [#part-ui3-color](#part-ui3-color) | 强调色与导航栏底色设计说明.md |


---

## 第一部　功能常量与设置面板设计 {#part-ui3-settings}

> 源分册：`功能常量与设置面板设计.md`（N2；快照 `_archive/workbench-ui-cluster/2026-12-21-n2-UI3/`）

### 一、背景与目标

#### 1.1 问题

功能常量散落在三处：

- `packages/contracts` 的 Zod 上限（标题、正文、标签、批量）；
- `apps/api` 的服务限额与阈值（上传、别名、版本、相似度、置信度）；
- `apps/web` 的交互常量（自动保存、防抖、抽屉宽度、轮询次数）。

作者能感知到的只是「为什么最多 10 个」「为什么 20MB 传不上」，看不到值、出处与影响；研发改一个值时，前端提示、后端校验与文档三处容易不同步。

#### 1.2 目标

| 目标 | 可验证结果 |
| --- | --- |
| 一份清单 | 所有功能常量有唯一登记项，含现值、来源、语义与可调性 |
| 一个面板 | 按功能分类展示，支持搜索、注解、恢复默认 |
| 一条口径 | 同一语义只保留一个键；前端提示与后端校验读同一值 |
| 安全边界 | 安全/容量限额默认只读，不允许作者绕过 |

#### 1.3 非目标

- 不把所有常量都做成可调；安全限额、协议版本、布局几何保持只读。
- 不做多租户差异化套餐。
- 不把环境变量（数据库地址、密钥、端口）搬进面板。
- 不在本文写代码或迁移。

---

### 二、排查方法与口径

#### 2.1 范围

| 层 | 排查对象 |
| --- | --- |
| `packages/contracts` | 数值上限、字符串长度、批量与版本常量 |
| `apps/api/src` | 服务层限额、阈值、批大小、超时、TTL、环境默认值 |
| `apps/web/src` | 自动保存、防抖、轮询、抽屉/画布尺寸、导入上限 |
| `apps/api/src/config/env.ts` | 系统级环境变量（只登记，不入面板） |

已排除：枚举值、错误码、协议标记、颜色、CSS 尺寸、测试假数据、第三方库默认值。

#### 2.2 分类规则

1. **可调**：只影响当前作者的体验或工作流，且调大调小不会绕过安全边界。
2. **只读**：安全/容量/成本限额、契约约束、模型阈值、后台任务参数。
3. **不入面板**：协议版本、状态枚举、布局像素、存储路径、密钥、端口。
4. **同义合并**：同一语义在前端与后端各有一份的，合并为一个键；语义不同但数值相同的，保留两项并注解差异。
5. **契约优先**：`packages/contracts` 已设 `.max()` 的键一律锁定；确需放宽，另立契约变更，不在面板直接放开。
6. **容量硬顶**：容量类高级项必须有服务端 `hard_max`，运行时取「作者值」与「硬顶」的较小值；未给出硬顶前保持锁定。

#### 2.3 统计总览

| 项 | 数量 |
| --- | --- |
| 原始常量出现次数（含重复） | 92 |
| 去重后设置项 | 65 |
| 其中基础可调 | 7 |
| 其中高级可调 | 26 |
| 其中锁定 | 32 |
| 同义重复组 | 6（另有 3 个上传/存储别名视图） |
| 第二轮新增候选 | 21（加入 9，保留代码 12） |
| 涉及模块 | 写作、知识库、角色、剧情、协同、智能体、界面 |

> 统计口径：一个「设置项」对应一个稳定键；同一常量在多处出现只计一次；上传与存储的 3 个聚合视图不重复计数；布局像素、协议版本与内部算法参数不计入 65。  
> 计数公式：§3.1–§3.7 基础视图共 59 项，扣除 §3.6 的 3 个上传/存储别名后为 56；加 §3.9 新增 9 项，合计 65。§3.8 的 18 项是这 56 项中已有键的高级视图，不新增计数；锁定 32 = 56 − 基础 6 − 高级 18（§3.1–§3.7 范围）。

#### 2.4 分类分布

| 分类 | 设置项 | 基础可调 | 高级可调 | 锁定 |
| --- | --- | --- | --- | --- |
| 写作与编辑器 | 10 | 2 | 6 | 2 |
| 知识库 | 18 | 0 | 7 | 11 |
| 角色与关系 | 9 | 0 | 4 | 5 |
| 剧情、协同与导入 | 8 | 0 | 4 | 4 |
| 智能体与生成 | 6 | 0 | 1 | 5 |
| 界面与体验 | 14 | 5 | 4 | 5 |
| 合计 | 65 | 7 | 26 | 32 |

---

### 三、分类清单

> 下表「基础可调」只表示默认面板是否直接开放；标「否」的项若在 §3.8 出现，表示它属于高级可调，需开启高级模式；未在 §3.8/§3.9 出现的「否」项为锁定。
> 上传与存储在 §3.6 只做聚合视图，不重复计数。
> 键名按功能域命名（如 `writing.knowledge_page_size` 归写作台），来源模块另列，不因文件位置改名。

#### 3.1 写作与编辑器（8 项）

| 键 | 现值 | 来源 | 基础可调 | 注解 |
| --- | --- | --- | --- | --- |
| `writing.autosave_delay_ms` | 300 毫秒 | `apps/web/src/editor/use-chapter-writer.ts` | 是 | 停止输入后多久同步云端；调小更实时但请求更多，调大更省请求但异常关闭可能多丢一段 |
| `writing.knowledge_page_size` | 20 条 | `apps/web/src/knowledge/knowledge-panel.tsx` | 是 | 知识库检索每页条数；过大首屏变慢，过小翻页频繁 |
| `writing.chapter_title_max` | 120 字 | `packages/contracts/src/writing.ts` | 否 | 章节标题契约上限；改小会使存量标题不可编辑 |
| `writing.selection_max_chars` | 4000 字 | `apps/api/src/editor/selection-task.service.ts` | 否 | 单次划词改写选区上限；过大增加模型成本与超时 |
| `writing.selection_max_candidates` | 3 个 | 同上 | 否 | 一次改写返回的候选数；增加会提高生成成本 |
| `writing.selection_rate_limit_max` | 10 次 / 60 秒 | 同上 | 否 | 划词改写频率限制，防止误触与刷接口 |
| `writing.continue_before_limit` | 2000 字 | `apps/api/src/ai/selection-rewrite.provider.ts` | 否 | 续写最多带入多少前文；过大挤占上下文 |
| `writing.prompt_budget_chars` | 6000 字 | 同上 | 否 | 改写提示词的上下文预算 |

#### 3.2 知识库（17 项）

| 键 | 现值 | 来源 | 基础可调 | 注解 |
| --- | --- | --- | --- | --- |
| `knowledge.upload_max_mb` | 20 MB | `apps/api/src/knowledge/upload.parser.ts` | 否 | 单文件上传上限；过大解析占内存、易超时 |
| `knowledge.upload_file_count_max` | 10 个 | `packages/contracts/src/knowledge-job.ts` | 否（锁定） | 单次上传/导入文件数；对应队列容量；契约常量 `KNOWLEDGE_JOB_FILE_COUNT_MAX` |
| `knowledge.text_max_chars` | 20,000,000 字 | `packages/contracts/src/knowledge.ts` | 否 | 单条知识正文上限；契约约束 |
| `knowledge.title_max` | 200 字 | 同上 | 否 | 标题上限 |
| `knowledge.section_content_max` | 20,000 字 | 同上 | 否 | 结构化字段单字段上限 |
| `knowledge.tag_name_max` | 40 字 | 同上 | 否 | 单个标签长度 |
| `knowledge.tag_count_max` | 20 个 | 同上 | 否 | 单条知识标签数 |
| `knowledge.batch_max` | 200 条 | 同上 | 否 | 批量删除/移动/打标上限 |
| `knowledge.excerpt_max` | 160 字 | 同上 | 否 | 列表与搜索摘要长度 |
| `knowledge.backup_entries_max` | 2000 条 | `packages/contracts/src/knowledge-portability.ts` | 否 | 单次备份/恢复条目上限 |
| `knowledge.backup_links_max` | 5000 条 | 同上 | 否 | 单次备份/恢复关联上限 |
| `knowledge.chunk_threshold` | 6000 字 | `apps/api/src/knowledge/knowledge-parser.service.ts` | 否 | 超长文本分块阈值；调小增加模型调用次数 |
| `knowledge.structure_input_max_chars` | 8,000,000 字 | `apps/api/src/knowledge/structure.provider.ts` | 否 | 结构解析输入上限，保护上下文 |
| `knowledge.link_similarity_threshold` | 0.15 | `apps/api/src/knowledge/knowledge-linker.service.ts` | 否 | 自动关联相似度；调低引入弱相关 |
| `knowledge.structure_similarity_threshold` | 0.35 | `apps/api/src/knowledge/knowledge-structure.handler.ts` | 否 | 结构去重相似度；过低会误合并 |
| `knowledge.confidence_auto_threshold` | 0.75 | `apps/api/src/knowledge/knowledge-type-orchestrator.ts` | 否 | 类型识别自动采纳阈值 |
| `knowledge.confidence_confirm_threshold` | 0.5 | 同上 | 否 | 类型识别待确认阈值 |

#### 3.3 角色与关系（8 项）

| 键 | 现值 | 来源 | 基础可调 | 注解 |
| --- | --- | --- | --- | --- |
| `character.alias_max` | 10 个 | `apps/api/src/character/character.service.ts` | 否（锁定） | 角色别名上限；契约 `characterSchema.aliases.max(10)` |
| `character.attributes_max` | 20 条 | `apps/web/src/character/character-inspector.tsx` | 否（锁定） | 自定义属性上限；契约 `characterAttributesSchema.max(20)` |
| `character.list_default_limit` | 200 条 | `apps/api/src/character/character.controller.ts` | 否 | 未指定 limit 时的默认返回数 |
| `character.list_max_limit` | 500 条 | 同上 | 否 | 单次列表最多返回数 |
| `character.owners_max` | 10 个 | `apps/api/src/plot/plot-owner.service.ts` | 否（锁定） | 单个剧情节点归属角色上限；契约 `.max(10)` |
| `character.avatar_max_mb` | 1 MB | `apps/api/src/character/character-avatar.service.ts` | 否 | 头像文件上限 |
| `character.scan_batch_size` | 50 条 | `apps/api/src/character/character-scan.service.ts` | 否 | 扫描批大小，后台吞吐参数 |
| `character.scan_excerpt_max` | 120 字 | 同上 | 否 | 扫描摘录长度 |

#### 3.4 剧情、协同与导入（8 项）

| 键 | 现值 | 来源 | 基础可调 | 注解 |
| --- | --- | --- | --- | --- |
| `plot.chat_room_max_per_work` | 10 个 | `packages/contracts/src/chat-room.ts`、`apps/api/src/chat-room/chat-room.service.ts` | 否（锁定） | 单作品聊天室上限；契约常量 `CHAT_ROOM_MAX_PER_WORK = 10` |
| `plot.collab_max_citations` | 8 条 | `apps/api/src/config/env.ts` | 否 | 协同结果引用上限；影响证据密度 |
| `plot.collab_archive_max_attempts` | 5 次 | 同上 | 否 | 归档任务重试上限 |
| `plot.derivation_preview_poll_limit` | 40 次 | `apps/web/src/plot/plot-derivation-panel.tsx` | 否 | 推衍预览轮询上限 |
| `plot.generation_preview_poll_limit` | 30 次 | `apps/web/src/plot/plot-generation-preview.tsx` | 否 | 自动建树预览轮询上限 |
| `plot.zoom_max` | 2 倍 | `apps/web/src/plot/plot-workspace.tsx` | 否 | 剧情画布最大缩放 |
| `writing.work_upload_max_mb` | 5 MB | `apps/api/src/writing/work-upload.validator.ts` | 否 | 作品导入单文件上限 |
| `writing.work_upload_file_count_max` | 10 个 | `apps/api/src/writing/work.controller.ts` | 否 | 作品导入文件数上限 |

#### 3.5 智能体与生成（6 项）

| 键 | 现值 | 来源 | 基础可调 | 注解 |
| --- | --- | --- | --- | --- |
| `ai.agent_version_max` | 50 个 | `apps/api/src/agent/agent-version.service.ts` | 否 | 每智能体保留版本数 |
| `ai.workflow_version_max` | 50 个 | `packages/contracts/src/workflow.ts` | 否（锁定） | 工作流版本保留数；契约常量 `MAX_WORKFLOW_VERSIONS = 50` |
| `ai.flow_total_steps` | 11 步 | `apps/api/src/agent/flow-progress.service.ts` | 否 | 工作流进度条总步数 |
| `ai.embedding_dim` | 1024 | `apps/api/src/config/env.ts` | 否 | 嵌入维度；与模型绑定 |
| `ai.collab_http_timeout_ms` | 120000 毫秒 | 同上 | 否 | 协同 HTTP 超时 |
| `ai.session_ttl_seconds` | 604800 秒 | 同上 | 否 | 登录会话有效期；安全参数 |

#### 3.6 上传与存储（3 个别名视图，不进入注册表）

| 键 | 现值 | 来源 | 基础可调 | 注解 |
| --- | --- | --- | --- | --- |
| `storage.knowledge_upload_max_mb` | 20 MB | 同 `knowledge.upload_max_mb` | 否 | 与知识库上传合并，不重复设置 |
| `storage.work_upload_max_mb` | 5 MB | 同 `writing.work_upload_max_mb` | 否 | 与作品导入合并 |
| `storage.avatar_max_mb` | 1 MB | 同 `character.avatar_max_mb` | 否 | 与角色头像合并 |

> 上传类只保留语义键，不按「上传入口」重复建项；面板在「上传与存储」分组下用聚合视图展示。`storage.*` 只是别名视图，不写入 `feature_settings`，也不计入 65。

#### 3.7 界面与体验（9 项）

| 键 | 现值 | 来源 | 基础可调 | 注解 |
| --- | --- | --- | --- | --- |
| `interface.sidebar_default_expanded` | 关闭 | `apps/web/src/layout/module-layout.tsx` | 是 | 进入模块时侧栏是否默认展开 |
| `interface.reduce_motion` | 关闭 | `apps/web/src/app.tsx` | 是 | 关闭过渡与动画，适合长时间写作 |
| `interface.knowledge_search_debounce_ms` | 300 毫秒 | `apps/web/src/knowledge/knowledge-drawer.tsx` | 是 | 搜索输入防抖；调小更跟手但请求更多 |
| `interface.knowledge_drawer_default_width` | 380 像素 | 同上 | 是 | 知识抽屉默认宽度 |
| `interface.knowledge_drawer_min_width` | 360 像素 | 同上 | 否 | 抽屉可拖拽最小宽度 |
| `interface.knowledge_drawer_max_width` | 420 像素 | 同上 | 否 | 抽屉可拖拽最大宽度 |
| `interface.knowledge_highlight_ms` | 1800 毫秒 | 同上 | 否 | 引用成功后的高亮时长；属视觉节奏，保持内建 |
| `interface.character_compact_max_width` | 767 像素 | `apps/web/src/character/character-list.tsx` | 否 | 角色紧凑布局断点 |
| `interface.plot_node_geometry` | 200×88 / 间距 260/120 | `apps/web/src/plot/plot-layout.ts` | 否 | 画布几何，改动会影响坐标与布局，不入可调 |

#### 3.8 高级可调参数（18 项）

> 基础模式默认不显示；开启「高级参数」后出现在对应分类下，每项带风险提示与二次确认。
> 这 18 项是 §3.1–§3.7 中已有键的高级视图，不新增计数；契约项与容量硬顶项不在其中。

| 键 | 现值 | 建议范围 | 注解与风险 |
| --- | --- | --- | --- |
| `writing.selection_max_chars` | 4000 字 | 500–20000 | 划词改写选区上限；调大增加模型成本与超时概率，服务端仍需硬上限 |
| `writing.selection_max_candidates` | 3 个 | 1–5 | 候选数；调大提高生成成本与等待时间 |
| `writing.continue_before_limit` | 2000 字 | 200–20000 | 续写带入前文长度；过大挤占上下文，过小可能接不上 |
| `writing.prompt_budget_chars` | 6000 字 | 1000–32000 | 改写提示词预算；与模型上下文窗口绑定，超限会被截断 |
| `knowledge.upload_max_mb` | 20 MB | 1–200 | 单文件上传上限；调大增加解析内存与超时风险 |
| `knowledge.chunk_threshold` | 6000 字 | 1000–32000 | 结构解析分块阈值；调小增加模型调用次数，调大可能超上下文 |
| `knowledge.link_similarity_threshold` | 0.15 | 0–1 | 自动关联相似度；调低引入弱相关，调高可能漏关联 |
| `knowledge.structure_similarity_threshold` | 0.35 | 0–1 | 结构去重相似度；过低误合并，过高漏合并 |
| `knowledge.confidence_auto_threshold` | 0.75 | 0–1 | 类型识别自动采纳阈值；调低会更多自动分类 |
| `knowledge.confidence_confirm_threshold` | 0.5 | 0–1 | 类型识别待确认阈值；需低于自动采纳阈值 |
| `character.list_default_limit` | 200 条 | 20–1000 | 角色列表默认返回数；过大首屏与画布变慢 |
| `character.list_max_limit` | 500 条 | 20–2000 | 列表单次上限；需大于等于默认值 |
| `character.avatar_max_mb` | 1 MB | 1–10 | 头像上限；调大增加存储与传输成本 |
| `plot.collab_max_citations` | 8 条 | 1–50 | 协同引用上限；调大增加上下文与渲染长度 |
| `plot.derivation_preview_poll_limit` | 40 次 | 5–200 | 推衍预览轮询次数；调大等待更久、请求更多 |
| `plot.generation_preview_poll_limit` | 30 次 | 5–200 | 自动建树轮询次数；调大等待更久 |
| `plot.zoom_max` | 2 倍 | 1–5 | 画布最大缩放；调大可能让节点超出可视区 |
| `ai.agent_version_max` | 50 个 | 5–500 | 智能体版本保留数；调大占用更多存储 |

高级模式规则：

1. 默认关闭，开启后只对当前浏览器会话生效；服务端仍校验可调性与范围。
2. 阈值类（相似度、置信度）修改后，只影响新任务；已入队任务用快照值。
3. 成对约束（自动采纳阈值 > 待确认阈值、列表上限 ≥ 默认值）在保存时校验。
4. 调大上传/头像/版本类参数时，卡片显示「可能增加内存、存储或模型成本」。

#### 3.9 第二轮补漏（新增 9 项）

> 对前端表单、分页、导入与后台算法再扫一遍后新增；其中 8 项为高级可调、1 项为基础可调。

| 键 | 现值 | 建议范围 | 等级 | 注解与风险 |
| --- | --- | --- | --- | --- |
| `writing.entry_text_max` | 20,000 字 | 1000–20,000,000 | 高级 | 知识录入表单正文上限；当前小于契约 2000 万字上限，调大需同步前端校验与提示 |
| `writing.outline_summary_max` | 20,000 字 | 1000–1,000,000 | 高级 | 大纲摘要表单上限；过大影响编辑与保存性能 |
| `knowledge.chunk_size` | 3000 字 | 500–16000 | 高级 | 分块后的单块大小；与分块阈值成对，过大可能超上下文 |
| `character.import_max_mb` | 5 MB | 1–50 | 高级 | 角色包导入文件上限；调大增加解析内存与失败面 |
| `interface.toast_duration_ms` | 2200 毫秒 | 800–10000 | 基础 | 轻提示停留时长；过短看不清，过长遮挡操作 |
| `interface.character_zoom_max` | 2 倍 | 1–5 | 高级 | 角色画布最大缩放；与剧情画布缩放分开，避免互相影响 |
| `interface.agent_page_size` | 10 条 | 5–100 | 高级 | 智能体列表每页条数；过大首屏变慢 |
| `interface.ai_task_page_size` | 50 条 | 10–200 | 高级 | AI 任务面板每页条数；过大增加轮询与渲染负担 |
| `interface.knowledge_list_limit` | 50 条 | 10–200 | 高级 | 知识抽屉/管理页单次列表条数；过大影响抽屉滚动性能 |

第二轮保留在代码、不进入面板的 12 项：`SIMILAR_TOP_K` 10、`SIMILAR_MAX_RESULTS` 3、`LINK_TOP_N` 3、分块重叠 200、SSE 心跳 15 秒、引用快照 16000 字、搜索索引截断 2000 字、解析文本上限 800 万字、Markdown 标题 60 字、备份批大小 50、坐标上限 1,000,000、归档桩偏移 160。理由：属于内部算法、协议或几何约束，调错会破坏索引、布局或任务稳定性。

#### 3.10 等级判定与计数复算

| 等级 | 判定 | 数量 |
| --- | --- | --- |
| 基础 | 「基础可调=是」 | 7 |
| 高级 | §3.8 的 18 项 + §3.9 的 8 项 | 26 |
| 锁定 | 基础=否，且不在 §3.8/§3.9 高级表 | 32 |
| 合计 | 基础 + 高级 + 锁定 | 65 |

> 复算：§3.1–§3.7 唯一键 56 + §3.9 新增 9 = 65；§3.8 是 56 中 18 个键的高级视图，不新增计数；§3.6 的 3 个 `storage.*` 是别名视图，不进入注册表。

#### 3.11 容量类硬顶

| 键 | 现值 | 作者可调上限 | 服务端 `hard_max` | 说明 |
| --- | --- | --- | --- | --- |
| `knowledge.upload_max_mb` | 20 MB | 200 | 200 | 超出按 200 MB 拒绝，不能只靠前端提示 |
| `character.avatar_max_mb` | 1 MB | 10 | 10 | 头像存储与传输上限 |
| `ai.agent_version_max` | 50 | 500 | 500 | 版本快照保留上限；超出清理最旧 |
| `character.list_max_limit` | 500 | 2000 | 2000 | 列表单次上限；需同步控制器 `MAX_LIMIT` |
| `knowledge.chunk_size` | 3000 | 16000 | 16000 | 分块上限；需与模型上下文预算联动 |

> 契约项（`alias_max`、`attributes_max`、`owners_max`、`upload_file_count_max`、`chat_room_max_per_work`、`workflow_version_max`）已锁定，不进入本表；未给出 `hard_max` 的容量项一律保持锁定。

---

### 四、重复与冲突

| 组 | 重复位置 | 处理 |
| --- | --- | --- |
| 聊天室上限 | `packages/contracts/src/chat-room.ts` 与 `apps/api/src/chat-room/chat-room.service.ts` 均为 10 | 合并为 `plot.chat_room_max_per_work`，契约与服务读同一常量 |
| 节点归属上限 | `apps/web/src/plot/plot-archived.ts` 的 `MAX_NODE_OWNERS` 与 `apps/api/src/plot/plot-owner.service.ts` 的 `OWNERS_MAX` 均为 10 | 合并为 `character.owners_max` |
| 别名上限 | 前端 `MAX_ALIASES` 10、后端 `ALIAS_MAX` 10 | 合并为 `character.alias_max` |
| 知识上传 | 前端 `UPLOAD_MAX_BYTES` 20MB、后端 `UPLOAD_MAX_BYTES` 20MB | 合并为 `knowledge.upload_max_mb`，前后端同读 |
| 文本分块 | `knowledge-parser` 的 `CHUNK_THRESHOLD` 6000、`structure.provider` 的 `STRUCTURE_CHUNK_MAX` 6000 | 语义不同（解析分块 vs 结构分块），保留两项并注解差异，不合并 |
| 版本上限 | 智能体 50、工作流 50 | 语义不同，保留两项；仅默认值相同 |

---

### 五、设置面板信息架构

#### 5.1 入口与布局

- 左侧导航新增「设置」，与「作品库 / 知识库 / 智能体 / 工作流 / 模型 / 后台」并列。
- 兼容 `open_settings` 工具：旧工具当前指向 `#admin`，需迁移到 `/settings`，可选 `?key=` 定位；未迁移前在工具层标记“仅旧设置页”，不假装兼容。
- 面板顶部：标题、说明、搜索框、「显示高级参数」开关、保存/恢复默认。
- 主体：按 §三 分类分区，每区一张说明卡 + 参数列表。
- 底部或右侧：当前分类的「基础可调 / 高级可调 / 锁定」计数。

#### 5.2 单项卡片

| 区域 | 内容 |
| --- | --- |
| 标题行 | 中文名 + 稳定键 + 等级徽标（基础可调 / 高级可调 / 锁定） |
| 注解 | 影响什么、调大调小的后果、默认值、范围/单位 |
| 来源 | 代码路径（锁定项必显；可调项可折叠） |
| 控件 | 数字输入 / 开关 / 下拉；锁定项显示当前值与「内建」 |
| 操作 | 恢复默认（可调项） |

#### 5.3 交互规则

1. 编辑后先本地暂存，点「保存更改」统一提交；离开有未保存修改时提示。
2. 基础与高级可调项都按注册表的 `min/max` 做前端校验，服务端二次校验。
3. 高级参数默认隐藏；开启后卡片显示风险提示，保存前弹一次确认。
4. 高级开关只对当前浏览器会话生效，不写入服务端；避免误以为永久开启。
5. 锁定项不渲染输入控件，只显示当前值与来源，避免误以为可改。
6. 搜索匹配中文名、键名、注解与来源；搜索命中高级项时自动提示开启高级模式。
7. 保存成功只影响后续请求；已有数据不回溯，卡片上注明「新请求生效」。

#### 5.4 空态与错误

- 加载失败：显示错误与「重试」，可调项禁用，锁定项仍展示默认值。
- 保存失败：保留本地草稿，提示具体键与原因。
- 未知键：面板忽略并记录前端日志，不阻塞整页。

---

### 六、注解规范

每个设置项必须有六段注解，缺一不可：

| 段 | 要求 | 示例 |
| --- | --- | --- |
| 中文名 | 作者能懂，不用内部代号 | 「自动保存延迟」 |
| 影响 | 这个值改变什么行为 | 「停止输入后多久同步云端」 |
| 调整后果 | 调大/调小的代价 | 「调小更实时，但请求更多」 |
| 默认与范围 | 默认值、最小值、最大值、单位 | 「默认 300，范围 100–5000 毫秒」 |
| 等级 | 基础可调 / 高级可调 / 锁定 | 「基础可调」 |
| 来源 | 代码路径或契约文件 | `apps/web/src/editor/use-chapter-writer.ts` |

锁定项额外注明「为什么锁定」：安全限额、契约约束、成本保护、布局几何四类之一；高级项额外显示「调大可能增加成本/等待/存储」的风险提示。

---

### 七、数据与接口设计

#### 7.1 注册表

- 位置：`packages/contracts` 新增 `feature-settings.ts`。
- 内容：分类、键、中文名、注解、类型、默认值、范围、单位、等级、来源，以及 `source_kind` / `contract_max` / `hard_max` / `runtime_state`。
- 约束：键一旦发布不复用；废弃项保留并标 `deprecated`。
- 等级：`basic` 直接展示；`advanced` 需开启高级模式；`locked` 只读展示。
- `source_kind`：`contract` / `service` / `ui` / `env`；契约项必须锁定，不能进入高级可调。
- `runtime_state`：`active`（已接入运行时）/ `display_only`（只展示不可改）/ `pending_wire`（已设计、待 P1 接入）；P0 只允许写 `active` 键。
- `hard_max`：容量类键的服务端硬顶，运行时取 `min(作者值, hard_max)`；没有 `hard_max` 的容量项保持锁定。

#### 7.2 持久化

- 不新建表；在 `site_config` 增加 `feature_settings jsonb NOT NULL DEFAULT '{}'`。
- 迁移：新增列、实体字段、默认值回填与 up/down；`site_config` 仍是每作者一条，随作者级联删除。
- 写入：独立更新 `feature_settings` 列，避免整实体 `save` 覆盖站点设置；`GET /site-config` 不暴露该列。
- 只存 `active` 键的覆盖值；未出现的键按注册表默认值；`display_only` / `pending_wire` 不写覆盖，前端只读展示。
- 备份与审计：`feature_settings` 随 `site_config` 备份；变更写审计，不记录敏感值。

#### 7.3 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/api/v1/feature-settings` | 返回注册表分类 + 当前作者有效值 + 覆盖值 |
| `PUT` | `/api/v1/feature-settings` | 提交基础/高级键的覆盖值，服务端校验范围、等级与成对约束 |
| `DELETE` | `/api/v1/feature-settings/:key` | 删除单项覆盖，回退默认 |

- GET 返回 `definitions`（含等级、`runtime_state` 与来源）与 `values`，前端无需内置一份清单。
- PUT 只接受 `runtime_state=active` 的 basic/advanced 键；`advanced` 键需请求体带 `advanced: true`，否则 `409 FEATURE_SETTING_ADVANCED_REQUIRED`；`locked` 键返回 `409 FEATURE_SETTING_READONLY`；`pending_wire` / `display_only` 返回 `409 FEATURE_SETTING_NOT_WIRED`。
- `advanced: true` 只是二次确认，不是权限边界：作者本来就有权改自己的设置，服务端不据此判断“是否高级用户”。
- 数值按注册表范围校验；字符串长度 ≤200；布尔严格；成对约束（列表上限 ≥ 默认值、自动阈值 > 确认阈值）服务端校验。
- 读写挂 `SessionGuard`，写挂 `CsrfGuard`。

#### 7.4 运行时生效

| 类型 | 生效方式 |
| --- | --- |
| 前端体验项 | 启动加载后写入上下文；保存后即时生效 |
| 服务层限额 | 请求时读取作者有效值；缓存 60 秒，保存后失效；多实例用 Redis 发布/订阅或缩短 TTL |
| 静态契约上限 | 不参与运行时覆盖，只读展示 |
| 后台任务参数 | 入队时快照，已在队列的任务不回溯 |
| 环境变量 | 不入面板，只读展示来源与当前值（脱敏） |
| 未接入项 | `pending_wire` / `display_only` 只展示，不参与运行时读取，也不写覆盖 |

---

### 八、权限、审计与回滚

- 作者只能读写自己的 `feature_settings`；跨作者 `404`。
- 审计记录 `author_id`、变更键、旧值、新值、时间；不记录敏感信息。
- 回滚：单项删除覆盖即回默认；整表回滚按 `site_config` 备份恢复。
- 灰度：先开放 7 个基础项；高级 26 项默认隐藏，P0 只读展示，P1 逐项接入后再开放编辑。

---

### 九、范围决策

| # | 决策点 | 建议 | 理由 |
| --- | --- | --- | --- |
| 1 | 是否新建表 | 不新建，复用 `site_config.feature_settings` | 作者级、量小、随站点设置生命周期 |
| 2 | 可调范围 | 7 个基础项 + 26 个高级项；高级默认隐藏，需显式开启并二次确认 | 既让作者调得动，又不让安全限额默认暴露 |
| 3 | 契约上限 | 只读；6 个契约项已从高级表移除 | Zod 静态约束，运行时改会与校验不一致 |
| 4 | 环境变量 | 不入面板 | 属部署配置，非作者偏好 |
| 5 | 重复常量 | 合并 6 组同义项 | 避免前后端两套口径 |
| 6 | 面板入口 | 左侧导航「设置」，作者级 | 与「后台」站点配置分开，避免混入密钥 |
| 7 | 注解 | 强制六段 + 等级 + 锁定原因 | 作者能判断「改了会怎样」 |
| 8 | 生效时机 | 新请求生效，不回溯存量 | 避免历史数据被悄悄改写 |
| 9 | P0 高级项 | 只读展示、禁用编辑；`runtime_state=pending_wire` | 避免“保存成功但不生效” |
| 10 | 容量硬顶 | 每个容量项必须有 `hard_max`，运行时取 `min(作者值, hard_max)` | 防止调大绕过内存/队列/存储边界 |

---

### 十、分期建议（只设计，不排期）

| 阶段 | 内容 | 产出 |
| --- | --- | --- |
| P0 | 注册表、`site_config.feature_settings` 迁移、GET/PUT、设置页基础 7 项 + 高级 26 项（默认折叠，只读展示） | 作者能看到全部常量与注解，基础项生效；高级项不假装生效 |
| P1 | 服务层限额接入（26 项中可接入的子集；契约/锁定项不接） | 高级项逐步开放，前后端同源 |
| P2 | 阈值类（相似度、置信度、分块）与后台任务参数 | 仅对高级作者开放，默认折叠 |
| P3 | 导出/导入设置、团队模板 | 多作品复用 |

---

### 十一、风险与开放问题

#### 11.1 风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 可调项过多 | 作者误改导致体验变差 | 基础 7 + 高级 26；高级默认隐藏、二次确认、范围钳制 |
| 高级项调大 | 成本、内存或等待时间上升 | 卡片显示代价；`hard_max` 兜底；只影响新请求 |
| 前后端不同步 | 前端允许、后端拒绝 | 注册表单一来源；PUT 时二次校验 |
| 静态契约与运行时冲突 | 改大后写入失败 | 契约项锁定，已从高级表移除 |
| 缓存不一致 | 保存后旧值仍生效 | 保存后失效缓存；60 秒 TTL；多实例需广播或缩短 TTL |
| 面板变成「参数堆」 | 找不到项 | 分类 + 搜索 + 注解 + 等级筛选 |

#### 11.2 开放问题

| # | 问题 | 建议默认 |
| --- | --- | --- |
| 1 | 是否允许作者调服务端限额 | 允许高级模式调部分；安全/契约/环境项仍锁定 |
| 2 | 是否按作品覆盖 | 首版作者级，作品级列 P2 |
| 3 | 是否记录变更历史 | 记审计，不做版本树 |
| 4 | 是否提供 JSON 导入导出 | P3 |
| 5 | 锁定项是否展示环境变量 | 展示脱敏后的来源，不展示密钥 |

---

*本文只完成统计与设计，未修改任何代码；§九 已确认，落地顺序与任务拆分见技术方案。*

---

### 十、评审记录

> 评审日期：2026-12-02｜评审人：代理评审（AI 助手）｜维护人确认：2026-12-02｜结论：通过

| 项 | 结论 |
| --- | --- |
| 计数口径 | 统一为 7 基础 + 26 高级 + 32 锁定 = 65；`docs/README` 表格的「32 高级 / 26 锁定」笔误已修正 |
| §九 范围决策 | 5 项决策确认：首版作者级、审计不做版本树、JSON 导入导出 P3、锁定项只展示脱敏来源 |
| 与代码一致 | 65 项注册表以 `packages/contracts/src/feature-settings.ts` 为唯一来源；前端不内置第二份 |
| 未决项 | 作品级覆盖列 P2；`hard_max` 与控制器硬编码需在接入时逐项对齐 |
| 是否可编码 | 设计可以进入技术方案与任务拆解；本文不排期 |


---

## 第二部　强调色与导航栏底色设计说明 {#part-ui3-color}

> 源分册：`强调色与导航栏底色设计说明.md`（N2；快照 `_archive/workbench-ui-cluster/2026-12-21-n2-UI3/`）

### 一、背景

写作工作台页头与左侧章节导航栏本次调整中，引入了两类新的色彩决策，需在既有 Token 体系下**补充说明其选型依据、对比度校验与使用边界**，避免后续被当作「临时颜色」随意替换：

1. **强调色（离开类动作）** —— 用于「返回作品库」按钮。
2. **导航栏底色** —— 用于写作工作台左侧章节导航栏。

---

### 二、强调色：`--btn-accent-bg`（返回作品库）

#### 2.1 语义定位

「返回作品库」是**离开当前工作上下文**的动作，与工具栏内其余按钮（写作 / 角色版图 / 剧情树 / 创作工具 / 导出恢复数据 等）语义不同：

| 动作类型 | 语义 | 视觉语言 |
| --- | --- | --- |
| 创作功能入口（写作/角色版图/剧情树/创作工具） | 切换工作区 | `primary` 靛蓝 |
| 数据动作（导出恢复数据/接管写入/打开章节信息） | 维持在当前上下文 | `ghost` 中性 |
| **返回作品库** | **离开当前上下文** | **强调色（琥珀金）** |

> 选暖调琥珀金：与品牌靛蓝互补，视觉辨识度最高；且**同一页面强调色按钮 ≤ 1 处**（禁忌），避免与主色 CTA 抢位。此约束已写入《UI设计规范》§2.4.1。

#### 2.2 Token 与对比度校验

| Token | 浅色主题 | 深色主题 | 文字 | 对比度 |
| --- | --- | --- | --- | --- |
| `--btn-accent-bg` | `#B45309` | `#FBBF24` | 浅 `#FFFFFF` / 深 `#1C1005` | 白字 `#B45309` ≈ 5.4:1 ✅；深字 `#FBBF24` ≈ 9.1:1 ✅ |
| `--btn-accent-bg-hover` | `#92400E` | `#F59E0B` | 同 bg | 均 ≥ 4.5:1 ✅ |
| `--btn-accent-bg-active` | `#7C2D12` | `#D97706` | 同 bg | 均 ≥ 4.5:1 ✅ |

> 全部满足《UI设计规范》§2.6 的 **4.5:1 正文对比度标准**。

#### 2.3 使用边界

- **只作「离开」语义**：返回作品库、退出编辑等，**禁止**用作主 CTA 或「生成/创建」类动作。
- **浅/深主题均需同时提供 bg 与 text**，禁止只改底色导致文字对比度跌落。
- 组件落地：`apps/web/src/workbench/workbench.css` → `.sf-btn.btn-accent`，引用 `var(--btn-accent-bg*)`。

---

### 三、导航栏底色：`--nav-bg`（左侧章节导航栏）

#### 3.1 设计决策：有底色、去滑动条

左侧章节导航栏本次调整同时包含「**去滑动条**」与「**加底色**」两项，二者共同服务于同一目标——**在去掉传统滚动条干扰后，仍靠底色与正文白底明确区分面板边界**。

| 方案 | 效果 | 取舍 |
| --- | --- | --- |
| 白底 + 1px 描边（原状） | 仅靠描边区分，去滑动条后边界弱 | 保留（可作回退） |
| **有底色（蓝灰）** | 底色与正文形成弱对比区，不抢阅读焦点 | **采用** |
| 强对比底色 | 边界过强，干扰正文阅读 | 禁止 |

#### 3.2 色彩选择

| Token | 浅色主题 | 深色主题 | 依据 |
| --- | --- | --- | --- |
| `--nav-bg` | `#EEF2F7`（= `--bg-hover`） | `#172033` | 浅色复用既有蓝灰，弱对比不抢焦点；深色略深于 `--bg-secondary` 以维持边界 |

> **复用既有 Token**：浅色直接取 `--bg-hover`（`#EEF2F7`），避免新增色值；与顶部共享导航栏视觉衔接更紧。

#### 3.3 滚动条处理

- `scrollbar-width: none` + `::-webkit-scrollbar { display: none }`：隐藏滚动条但**保留可滚动能力**（内容超出仍可滚，滚轮可用）。
- 隐藏而非移除滚动条，避免内容不可达。

#### 3.4 使用边界

- **仅用于工作台左侧章节导航栏**，不扩散到右侧面板、中央工作区。
- 底色需保证与其中文字（`--text-primary`）对比度 ≥ 4.5:1：浅色 `#EEF2F7` 上 `#1A1A2E` ≈ 15:1 ✅；深色 `#172033` 上 `#F1F5F9` ≈ 14:1 ✅。
- 组件落地：`apps/web/src/workbench/workbench.css` → `.workbench-left { background: var(--nav-bg) }`。

---

### 四、落地位置与联动文件

| 文件 | 内容 |
| --- | --- |
| `packages/design-tokens/src/tokens.css` | `--btn-accent-bg*`、`--nav-bg` 令牌定义（浅/深双主题） |
| `apps/web/src/workbench/workbench.css` | `.sf-btn.btn-accent`、`.workbench-left` 底色与滚动条、`.panel-collapse-toggle` |
| `apps/web/src/workbench/panel-collapse-toggle.tsx` | 折叠/展开按钮组件（同款样式） |
| `docs/01-产品与设计/UI设计规范.md` | §2.4.1 强调色章节（本说明的上位基准） |

---

### 五、变更记录

| 日期 | 版本 | 说明 |
| --- | --- | --- |
| 2026-11-22 | v1.0 | 新增：强调色（返回作品库）与导航栏底色设计说明 |

