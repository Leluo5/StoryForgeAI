# 角色强化设计（RA-3 双层来源、RA-4 提升与关系时序、RA-5 同场编排）

> 版本：v0.3 · 状态：已评审（2026-12-02）
> 变更：v0.3（2026-12-02）评审修正：`ai_tasks` 无 `context` 列，`duetGroupId` / `characterId` 写 `input_summary`；`version_lock` 改为 `graph_version`，与双角色运行时的 `graphVersion` 对齐。v0.2（2026-12-02）评审修正：RA-4 流程 A 的 `linked_character_id` 指向知识库 `character` 条目，提升接口改回 `/knowledge/novels/:novelId/characters/promote`；补 `novelCharacterSchema` 必须加可选字段，否则 `.strict()` 拒绝回写。v0.1（2026-12-02）首版：补 RA-3/RA-4/RA-5 三块设计，承接角色方向 §2.3–§2.6。
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：技术方案 / 角色上下文
> 适用范围：研发（RA-3/RA-4/RA-5 评审与实施）
> 维护：02-技术与架构｜关联：[角色与 Agent 强化方向](../01-产品与设计/角色档案-卷R1-方向与字段.md#part-r1-direction)、[RA-0 技术方案](./角色档案双层模型与身份映射技术方案.md)、[RA-1 技术方案](./角色人设压缩卡技术方案.md)、[RA-2 技术方案](./角色记忆载体技术方案.md)、[指定角色提升为档案交互方案](../01-产品与设计/角色档案-卷R2-提升与弧光.md#part-r2-promote)、[双角色并行生成实现时序](../01-产品与设计/子图图谱-卷S3-多Agent运行时.md#part-s3-duet)
> 权威口径：本文补三块未设计能力；RA-0 的身份键与 RA-1 的卡片、RA-2 的记忆不在本文重定义。

---

## 〇、所属技术卷（N1 · 2026-12-21）

> **逻辑卷：T1 角色技术** · 门户：[已交付技术设计 · 卷册门户](./已交付技术设计-卷册门户.md)  
> **本文件角色：**T1 主干之一（RA-3/4/5）  
> **冲突裁决：**代码 + 契约 → RA-0 方案 → 本文 → 任务规划  
> 说明：本 §〇 为文档簇 N1 地图注记，**不改变**下文既有结论与版本状态；N2 单卷合并另批批准。


## 一、范围与依赖

| 切片 | 内容 | 前置 | 优先级 |
| --- | --- | --- | --- |
| RA-3 | 双层来源与绑定：全局档案 + 作品实例、显式覆盖、差异报告、切换回滚 | RA-0、RA-1 | P1 |
| RA-4 | 提升与关系时序：快照提升、出场建档、关系生效区间、`cast` | RA-0、RA-1 | P1 |
| RA-5 | 同场编排：2 人对峙、version 锁、按角色隔离失败、合并确认 | RA-0、RA-2、RA-4 | P2 |

三块共用 `work_id + character_id` 身份键；RA-3 的合并视图是 RA-4/RA-5 读取角色资料的唯一入口。

## 二、RA-3 双层来源与绑定

### 2.1 目标

- 全局 `knowledge_entries` 的 `character` 是作者级权威档案。
- 作品 `characters` 是实例，可显式覆盖部分字段。
- 运行时只读「全局档案 + 作品覆盖」合并视图，禁止双写。
- 作者可查看差异、切换来源、回滚切换。

### 2.2 数据模型

新增 `work_character_bindings`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | uuid | 主键 |
| `work_id` | uuid | 作品 |
| `character_id` | uuid | 作品角色实例 |
| `source_character_id` | uuid | 全局 `character` 条目，可空（纯作品角色） |
| `binding_mode` | enum | `global` / `instance` / `merged`，默认 `merged` |
| `overrides` | jsonb | 显式覆盖字段白名单，≤16 KB |
| `created_at` / `updated_at` | timestamptz | 时间 |

唯一键 `(work_id, character_id)`；`source_character_id` 必须指向同作者的 `character` 条目。覆盖白名单：`name`、`identity`、`background`、`personality`、`speech_style`、`abilities`、`notes`；`arc` 与 `key_quotes` 首版只读全局。

### 2.3 合并与差异

- 合并：全局值 + `overrides` 覆盖；空值不覆盖，`clear_overrides` 显式清除。
- 差异报告：逐字段返回 `globalValue` / `instanceValue` / `effectiveValue` / `source`。
- 切换 `binding_mode` 记审计；`merged → instance` 不删除覆盖，只改读取口径，可回滚。
- F11 写回改读合并视图，不再直接写全局字段。

### 2.4 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/works/:workId/characters/:characterId/profile` | 合并视图 |
| GET | `/works/:workId/characters/:characterId/profile-diff` | 差异报告 |
| PUT | `/works/:workId/characters/:characterId/profile-binding` | 设置来源与覆盖 |
| POST | `/works/:workId/characters/:characterId/profile-binding/rollback` | 回滚到上一版 |

### 2.5 验收

- 全局字段变更后，未覆盖的作品实例读到新值；已覆盖字段保持覆盖值。
- 差异报告逐字段可解释；切换来源可回滚；跨作品 404。
- F11 写回只写作品覆盖，不污染全局档案。

## 三、RA-4 提升与关系时序

### 3.1 提升与出场建档

拆两条流程，不混用：

| 流程 | 来源 | 目标 | 回写 |
| --- | --- | --- | --- |
| A 快照提升 | `novel.characters[]` 拆文快照 | 知识库 `character` | `linked_character_id` |
| B 出场建档 | `roleMarks`、M3c-2 锚点、手动标记 | 作品 `characters` | 不写 `linked_character_id` |

约束：姓名 + 别名查重；合并可逆；提升前展示将创建的字段；流程 B 不做语义识别。

> 【注意】流程 A 的 `linked_character_id` 指向 `knowledge_entries.id`（`entry_type='character'`），不是作品 `characters` 表 id。`novelCharacterSchema` 当前 `.strict()` 只允许 `name` / `description` / `relationships`，必须同批加可选 `linked_character_id` / `promoted_at`，否则回写 JSON 被拒绝。

### 3.2 关系时序

在既有 `character_relations`（`source_id` / `target_id` / `type_id` / `pair_key`）上增加：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `valid_from_chapter_id` | uuid | 生效起始章节，可空表示开篇 |
| `valid_to_chapter_id` | uuid | 生效结束章节，可空表示当前 |
| `valid_from_position` | integer | 起始章节的 `chapters.position`，用于生成范围 |
| `valid_to_position` | integer | 结束章节的 `chapters.position`，可空表示当前 |
| `valid_range` | int4range | 由 `valid_from_position` / `valid_to_position` 生成的列 |
| `change_reason` | text | 变更原因，≤100 字 |

迁移必须先删除既有 `uq_character_relations_pair_type (work_id, pair_key, type_id)`，再建排他约束：`EXCLUDE USING gist (work_id, pair_key, type_id, valid_range WITH &&)`。同一对角色同一关系类型的 `valid_range` 不重叠；默认继承上一章，只有变更才新增记录；冲突拒绝写入并提示。

> 【注意】`chapters.position` 在章节重排时会变化，时序区间需随重排重建；首版可限制「存在时序关系时禁止跨卷重排」，或在重排事务内重建全部 `valid_range`。

### 3.3 出场表与 `cast`

新增 `chapter_character_appearances`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `work_id` / `chapter_id` / `character_id` | uuid | 联合唯一 |
| `source` | enum | `manual` / `roleMark` / `anchor` |
| `confidence` | numeric | 0–1，手动为 1 |
| `created_at` | timestamptz | 时间 |

`cast` 不新增章节数组列，按章节查询 appearances 投影；手动来源复用 `roleMarks`，不新增第三个手工入口。

### 3.4 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/knowledge/novels/:novelId/characters/promote` | 快照提升（流程 A，建知识库 `character` 条目） |
| POST | `/works/:workId/characters/appearances` | 出场建档 / 标记（流程 B，建作品 `characters` 行） |
| GET | `/works/:workId/chapters/:chapterId/cast` | 章节出场投影 |
| GET | `/works/:workId/characters/:characterId/relations?chapterId=` | 当前章节生效关系 |
| POST | `/works/:workId/characters/:characterId/relations` | 新增关系区间 |
| PATCH | `/works/:workId/characters/:characterId/relations/:id` | 结束/修正区间 |

### 3.5 验收

- 同一对角色同一关系类型的生效区间不重叠；冲突返回 409。
- 当前章节视图只显示生效边，全书视图显示全部。
- 出场来源可追溯；删除章节时 appearances 标记失效，不静默丢失。
- 提升流程 A/B 各自可回滚，不互相写字段。
- 流程 A 回写后 `novelCharacterSchema` 仍可解析；`linked_character_id` 指向 `knowledge_entries.id`，删除档案后清空。

## 四、RA-5 同场编排

### 4.1 目标

首版只做 2 人「对峙（并行独白）」，不做 3 人、不做回合制对话。每角色独立记忆命名空间与卡片，结果分角色标注，合并前作者确认。

### 4.2 运行时

新增 `duet_groups`：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | uuid | 任务组 |
| `work_id` / `chapter_id` | uuid | 作品与章节 |
| `character_ids` | uuid[] | 首版固定 2 个 |
| `status` | enum | `running` / `partial` / `merged` / `failed` |
| `graph_version` | varchar(64) | 创建时的图谱快照版本，对应运行时 `graphVersion` |
| `created_at` | timestamptz | 时间 |

每角色一条 `ai_tasks`，用 `input_summary.duetGroupId` / `input_summary.characterId` / `input_summary.graphVersion` 关联；两条任务并行执行，各自注入自己的记忆、卡片与关系。`ai_tasks` 没有 `context` 列，禁止写 `context.duetGroupId`。失败按角色隔离：一方失败，另一方结果保留为 `partial`，不自动合并。

> 【注意】`input_summary` 是 JSONB；按 `duetGroupId` 反查任务需 GIN 索引或生成列，不能全表扫。

### 4.3 合并

- 合并写回走作品锁 + revision set；作者确认后才写正文。
- 合并结果标 `characterId` 与来源任务；冲突（同一段落两角色都写）由作者选择。
- 不做自动轮流、不做导演 Agent。

### 4.4 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/works/:workId/duet/tasks` | 创建 2 人对峙任务组 |
| GET | `/works/:workId/duet/groups/:id` | 任务组状态与两条任务 |
| POST | `/works/:workId/duet/groups/:id/merge` | 作者确认合并 |

### 4.5 验收

- 两名角色不串记忆、不串卡片；结果分角色标注。
- 一方失败不拖垮另一方；`partial` 可重试失败方。
- 合并前必须作者确认；合并写回走作品锁。
- 同场上限 2 人；第三人请求返回 400。
- `duet_groups.graph_version` 与两条任务的 `input_summary.graphVersion` 一致；不存在 `context` 字段。

## 五、任务与估时

| 切片 | 任务 | 估时 |
| --- | --- | --- |
| RA-3 | T01 绑定表与合并视图；T02 差异/切换/回滚；T03 F11 改读；T04 测试 | 8 人日 |
| RA-4 | T05 提升流程 A/B；T06 关系区间与排他约束；T07 出场表与 `cast`；T08 测试 | 10 人日 |
| RA-5 | T09 任务组与并行运行时；T10 合并与失败隔离；T11 测试 | 8 人日 |

合计约 26 人日；RA-3 先于 RA-4，RA-5 依赖 RA-2 与 RA-4。

## 六、风险与回滚

| 风险 | 应对 |
| --- | --- |
| 双写污染全局档案 | 只写作品覆盖；合并视图只读；审计 |
| 关系区间重叠 | 排他约束 + 应用层校验；冲突 409 |
| 出场重复建档 | 姓名 + 别名查重；合并可逆 |
| 同场串味 | 独立记忆命名空间；结果分角色；合并确认 |
| 回滚 | 关闭 `character.bindingV2` / `character.temporalRelations` / `character.duet` 三个开关，保留数据 |

## 七、验收与排期

- RA-3/RA-4 先评审再编码；RA-5 在 RA-2、RA-4 验收后启动。
- 每个切片单独开关，可独立回滚。
- 与 M3c-2 角色版图、M3c-6 信息差的字段口径以本文件 §二/§三为准，冲突时回到对应档案。

---

*本文为 RA-3/RA-4/RA-5 补设计，已评审；评审通过后按切片分别建任务卡与门禁。*

---

## 八、评审记录

> 评审日期：2026-12-02｜评审人：代理评审（AI 助手）｜维护人确认：2026-12-02｜结论：通过

- RA-3 先于 RA-4；RA-5 依赖 RA-2 与 RA-4。
- 关系区间用排他约束，冲突 409；出场表来源三选一，不新增手工入口。
- 同场首版只做 2 人对峙；三个开关独立回滚。
- 2026-12-02 复核修正：关系时序字段名改为既有 `source_id` / `target_id` / `type_id` / `pair_key`；排他约束前必须先删既有唯一键 `uq_character_relations_pair_type`；补 `valid_from_position` / `valid_to_position` 与章节重排风险。
- 2026-12-02 复核修正：`ai_tasks` 无 `context` 列，`duetGroupId` / `characterId` 写 `input_summary`；`version_lock` 改为 `graph_version`；每角色任务与 `duet_groups` 用 `input_summary` 关联；JSONB 反查需 GIN 索引或生成列。
