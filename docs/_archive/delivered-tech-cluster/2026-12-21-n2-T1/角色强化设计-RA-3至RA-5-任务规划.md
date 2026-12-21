# 角色强化设计任务规划（RA-3 至 RA-5）

> 版本：v0.1 · 状态：已评审（2026-12-11）
> 变更：v0.1（2026-12-11）首版：T01–T11、4 条车道、约 26 人日、G0–G6 门禁；三切片共享开关与合并视图入口。
> 评审：本规划已通过代理评审（AI 助手，2026-12-11）；评审记录见 §九。维护人确认后转「已确认」。
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：任务规划
> 适用范围：研发（RA-3 / RA-4 / RA-5 实施）
> 维护：02-技术与架构｜关联：[RA-3 至 RA-5 技术方案](./角色强化设计-RA-3至RA-5.md)、[角色与 Agent 强化方向](../01-产品与设计/角色档案-卷R1-方向与字段.md#part-r1-direction) §2.3–§2.6、[RA-2 技术方案](./角色记忆载体技术方案.md)、[RA-2 任务规划](./角色记忆载体任务规划.md)

---

## 〇、所属技术卷（N1 · 2026-12-21）

> **逻辑卷：T1 角色技术** · 门户：[已交付技术设计 · 卷册门户](./已交付技术设计-卷册门户.md)  
> **本文件角色：**T1 任务规划（RA-3～5）  
> **冲突裁决：**代码 + 契约 → RA-3～5 设计 → 本文  
> 说明：本 §〇 为文档簇 N1 地图注记，**不改变**下文既有结论与版本状态；N2 单卷合并另批批准。


## 一、范围与前置

- 前置：RA-0 的 `work_id + character_id` 身份键与合并视图；RA-1 的压缩卡与注入链路；RA-2 的记忆事件、摘要与注入（已交付）。
- 切片依赖：RA-3 先于 RA-4；RA-5 依赖 RA-2 与 RA-4。
- 不在本期：3 人同场、回合制对话、导演 Agent、按段落的关系时序、语义出场识别、向量检索、跨作品关系与记忆复用、全局档案的物理删除。
- 开关（三者默认全部关闭，可独立回滚，保留数据）：

| 开关 | 作用域 | 关闭时的行为 |
| --- | --- | --- |
| `character.bindingV2` | RA-3 绑定与覆盖 | 写接口 404；合并视图退化为「只读全局档案」；F11 写回退回原路径 |
| `character.temporalRelations` | RA-4 关系时序与出场 | 写接口 404；关系查询忽略区间（等价于当前「全时段生效」）；`cast` 为读接口，不受开关影响（仍可用） |
| `character.duet` | RA-5 同场编排 | 三个端点均 404；生成链路不创建 `duet_groups` |

- 读接口不受开关影响；生成链路注入一律 fail-open（返回空，不 404、不阻断写作）。

## 二、任务总表

| 编号 | 任务 | 车道 | 前置 | 估时 |
| --- | --- | --- | --- | --- |
| T01 | 契约、实体与迁移：绑定表 + 关系区间 + 出场表 + 任务组表 | L1 | 无 | 2.5 人日 |
| T02 | 合并视图服务：全局 + 覆盖合并、空值语义 | L2 | T01 | 1.5 人日 |
| T03 | 差异报告、来源切换与回滚 | L2 | T02 | 1.5 人日 |
| T04 | F11 写回改读合并视图 + API 四端点 | L4 | T02、T03 | 2 人日 |
| T05 | 提升流程 A/B 与查重合并 | L2 | T01 | 3 人日 |
| T06 | 关系时序：区间、排他约束、当前章节视图 | L3 | T01 | 3 人日 |
| T07 | 出场表与 `cast` 投影 | L3 | T01 | 2 人日 |
| T08 | RA-3 / RA-4 测试与回归 | L4 | T04、T05、T06、T07 | 1.5 人日 |
| T09 | 任务组与并行运行时 | L3 | T06、T07 | 4 人日 |
| T10 | 合并、失败隔离与重试 | L4 | T09 | 2.5 人日 |
| T11 | 测试矩阵、性能与文档回滚演练 | L4 | T08、T10 | 2 人日 |

粗估合计约 26 人日；关键路径 T01 → T02 → T03 → T04 → T08 约 8 人日，RA-5 分支 T01 → T06 → T07 → T09 → T10 约 13.5 人日。T05 / T06 / T07 依赖 T01 后可并行；T02 / T03 与 T05–T07 互不阻塞。

## 三、任务卡

### T01 契约、实体与迁移

- 契约（全部 zod，禁止裸 `object`）：
  - `packages/contracts/src/character-binding.ts`：`bindingModeSchema`（`global` / `instance` / `merged`）、`profileOverrideFieldSchema`（七字段白名单）、`setProfileBindingSchema`、`profileDiffSchema`。
  - `packages/contracts/src/character-temporal.ts`：关系区间字段、`appearanceSourceSchema`（`manual` / `roleMark` / `anchor`）、`castQuerySchema`。
  - `packages/contracts/src/character-duet.ts`：`duetGroupSchema`、`createDuetTaskSchema`（`characterIds` 长度固定 2）、`duetMergeSchema`。
  - `index.ts` 导出；契约单测覆盖非法字段、超长、长度越界。
- 实体：`work-character-binding.entity.ts`、`chapter-character-appearance.entity.ts`、`character-duet-group.entity.ts`；关系区间扩列加在既有 `character-relation.entity.ts`，不新建平行表。
- 迁移（与 up 同批给 down）：
  - `1762600000000-work-character-binding.ts`：新表 + 唯一键 `(work_id, character_id)` + `overrides` JSONB CHECK（≤16 KB）。
  - `1762600000100-character-relation-temporal.ts`：**先** `DROP CONSTRAINT IF EXISTS uq_character_relations_pair_type`，**再** 加 `valid_from_chapter_id` / `valid_to_chapter_id` / `valid_from_position` / `valid_to_position` / `valid_range`（int4range）/ `change_reason`，加 `btree_gist` 扩展与 `EXCLUDE USING gist (work_id, pair_key, type_id, valid_range WITH &&)`。
  - `1762600000200-chapter-character-appearance.ts`：新表 + 联合唯一 `(work_id, chapter_id, character_id)` + 索引 `(work_id, chapter_id)`。
  - `1762600000300-character-duet-group.ts`：新表 + `character_ids`（uuid[]，CHECK 长度 = 2）+ `graph_version` + 索引 `(work_id, chapter_id)`；`ai_tasks` 加 `GIN (input_summary)` 支撑按 `duetGroupId` 反查。
- 门禁 G0：迁移 up/down 全部通过；四张表结构、约束与索引命中；`character_binding_v2` 等开关默认关闭时既有 e2e 全绿（行为与当前一致）。

### T02 合并视图服务

- `character-profile-binding.service.ts`：`getMergedProfile(workId, characterId)` 返回全局值 + `overrides` 覆盖结果；空值（`null` / `''`）不覆盖；`arc` / `key_quotes` 首版只读全局。
- `binding_mode` 决定读取口径：`global` 只读全局，`instance` 只读覆盖，`merged` 全局 + 覆盖。
- 无绑定行时按「纯作品角色」返回，只含作品实例字段，不报错。
- 归属校验：作品非本人 404；角色不属该作品 404；`source_character_id` 指向他人全局条目 404。
- 门禁 G1：合并优先级、空值不覆盖、只读字段、三种 `binding_mode` 用例通过。

### T03 差异报告、来源切换与回滚

- `profile-diff`：逐字段返回 `globalValue` / `instanceValue` / `effectiveValue` / `source`（`global` / `override` / `absent`）。
- 切换 `binding_mode` 记审计（`audit_logs`，事件 `binding_mode_changed`，含 work_id / character_id / from / to）；`merged → instance` 不删除覆盖，只改读取口径，可回滚。
- 回滚：保存上一版 `(binding_mode, overrides)` 快照到 `overrides._previous` 之外的独立列 `previous_snapshot`（JSONB），回滚即写回并再记审计。
- 门禁 G2：差异报告逐字段可解释；切换与回滚幂等；跨作品 404。

### T04 F11 写回改读合并视图 + API 四端点

- F11 角色资料写回只写作品覆盖（`overrides`），禁止直接写全局 `knowledge_entries` 字段；测试断言全局行未变。
- `character-profile-binding.controller.ts`（`@UseGuards(SessionGuard)`，写端点加 `CsrfGuard`）：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/works/:workId/characters/:characterId/profile` | 合并视图 |
| GET | `/works/:workId/characters/:characterId/profile-diff` | 差异报告 |
| PUT | `/works/:workId/characters/:characterId/profile-binding` | 设置来源与覆盖 |
| POST | `/works/:workId/characters/:characterId/profile-binding/rollback` | 回滚到上一版 |

- 服务注册进 `CharacterModule`；开关关闭时写端点 404，读端点（profile / diff）仍可用。
- 门禁 G2：F11 回归用例通过；四端点 e2e 全绿；未登录 401。

### T05 提升流程 A/B 与查重合并

- 流程 A `POST /knowledge/novels/:novelId/characters/promote`：`novel.characters[]` 快照 → 知识库 `character` 条目，回写 `linked_character_id`（指向 `knowledge_entries.id`，`entry_type='character'`）与 `promoted_at`。
- **同批**给 `novelCharacterSchema` 加可选 `linked_character_id` / `promoted_at`，否则 `.strict()` 拒绝回写；补契约单测。
- 流程 B `POST /works/:workId/characters/appearances`：建作品 `characters` 行，**不写** `linked_character_id`。
- 查重：姓名 + 别名在同一作者/同一作品内匹配；命中返回候选，合并可逆（保留来源标记，可撤销合并）。
- 提升前返回「将创建的字段」清单（预览），由调用方确认后再落库。
- 门禁 G3：两条流程各自可回滚、互不写字段；查重命中与合并可逆用例通过；删除全局档案后 `linked_character_id` 清空。

### T06 关系时序

- 写入前应用层校验区间不重叠，DB 排他约束兜底；冲突返回 409，提示重叠区间与既有记录 id。
- 默认继承上一章：`valid_from` 为空表示开篇，`valid_to` 为空表示当前；只有变更才新增记录。
- 查询：`chapterId` 参数过滤 `valid_range @> position`；无参数返回全书视图。
- 章节重排：首版限制「存在时序关系时禁止跨卷重排」（返回 400），重排在事务内重建全部 `valid_range` 留作后续。
- 端点：`GET /works/:workId/characters/:characterId/relations?chapterId=`、`POST .../relations`、`PATCH .../relations/:id`。
- 门禁 G3：区间重叠 409；当前章节视图只显示生效边；全书视图显示全部；开关关闭时忽略区间。

### T07 出场表与 `cast` 投影

- `chapter_character_appearances` 写入去重（联合唯一键）；`source` 三选一，手动来源复用 `roleMarks`，不新增第三个手工入口。
- `GET /works/:workId/chapters/:chapterId/cast`：按章节投影 appearances，按 `confidence` 倒序、再按角色姓名稳定排序；不新增章节数组列。
- 删除章节时 appearances 标记失效（软失效列），不静默丢失。
- 门禁 G3：三来源可追溯；重复标记 409；删除章节后 cast 不再出现该角色。

### T08 RA-3 / RA-4 测试与回归

- 单测：合并、差异、切换回滚、提升 A/B、区间冲突、cast 投影。
- e2e（真实 PostgreSQL）：四端点 + 提升 + 关系 + cast，含跨作品 404、开关关闭 404。
- 回归：RA-0 / RA-1 / RA-2 既有 e2e 与单测全绿（`character-map`、`character-memory`、`ai-task`、`profile-card`）。
- 门禁 G4：全绿；无既有行为回归。

### T09 任务组与并行运行时

- `character-duet.service.ts`：`createGroup` 建 `duet_groups`（`character_ids` 长度必须 2，第三人返回 400）+ `graph_version` 快照 + 两条 `ai_tasks`。
- 关联字段写 `ai_tasks.input_summary`：`duetGroupId` / `characterId` / `graphVersion`；**禁止写 `context`**（该列不存在）。
- 每条任务注入各自的角色记忆命名空间（复用 RA-2 `resolveForGeneration`）、压缩卡与关系（按当前章节生效边）；两名角色不共享任何注入结果。
- 结果写回 `ai_tasks` 时按角色标注 `characterId`。
- 门禁 G5：两任务互不串记忆与卡片；`graph_version` 与两条任务的 `input_summary.graphVersion` 一致。

### T10 合并、失败隔离与重试

- 状态机：`running → partial | merged | failed`；一方失败，另一方结果保留为 `partial`，不自动合并。
- `POST /works/:workId/duet/groups/:id/merge`：作者确认后才写正文；写回走作品锁 + revision set；合并结果标 `characterId` 与来源任务。
- 冲突（同一段落两角色都写）返回冲突清单由作者选择，不自动取舍。
- `partial` 支持只重试失败方（重新创建该角色的一条任务，复用同 `duetGroupId`）。
- 门禁 G5：失败隔离、合并确认、写回走锁、重试失败方用例通过。

### T11 测试矩阵、性能与文档回滚演练

- 性能：单作品 200 角色、500 条关系、1,000 条出场的 `cast` 查询与合并视图 P95 < 100ms（基准脚本 `bench/character-binding-search.bench.ts`，固定 id 先清理再插入，幂等可重复）。
- 回归：M3a / M3b / M3c-2 生成与角色版图链路。
- 回滚演练：逐个关闭三个开关，记录行为与当前一致（RA-3 合并视图退化、RA-4 区间忽略、RA-5 端点 404）并留痕。
- 文档：更新 02 索引、`docs/README`、本规划实施记录与验证结论。
- 门禁 G6：链接可解析；回滚演练留痕；CI（typecheck / lint / build）通过。

## 四、依赖与并行

```text
T01 ──► T02 ──► T03 ──► T04 ──┐
   └──► T05 ───────────────────┼──► T08 ──┐
   └──► T06 ──► T07 ───────────┘          ├──► T11
                                          │
   T06 + T07 ──► T09 ──► T10 ────────────┘
```

- T05 / T06 / T07 仅依赖 T01，可并行；T02 / T03 与 T05–T07 互不阻塞。
- T08 收口 RA-3 与 RA-4；T09 / T10 属 RA-5 分支，与 T08 并行推进后统一在 T11 回归。

## 五、测试矩阵

| 层 | 用例 |
| --- | --- |
| 契约 | 非法覆盖字段、`binding_mode` 枚举、区间字段、`characterIds` 长度、`duetGroupId` 关联 |
| 单测 | 合并优先级与空值语义、差异报告、切换回滚、提升 A/B 查重与合并、区间冲突、cast 排序、任务组状态机 |
| API e2e | 四端点绑定 + 提升 + 关系 + cast + duet 三端点；跨作品 404；开关关闭 404；未登录 401 |
| 集成 | F11 写回只写覆盖不污染全局；生成链路注入合并视图与当前章节关系边 |
| 一致性 | 全局字段变更未覆盖实例读到新值；已覆盖字段保持；关系区间不重叠 |
| 失败路径 | duet 一方失败保 `partial`；合并冲突返回清单；章节重排与时序冲突 400 |
| 性能 | 200 角色 / 500 关系 / 1,000 出场下 `cast` 与合并视图 P95 < 100ms |

## 六、DoD

| 编号 | 验收项 |
| --- | --- |
| B01 | 运行时只读合并视图；无双写；F11 写回不污染全局档案 |
| B02 | 差异报告逐字段可解释；切换来源可回滚；跨作品 404 |
| B03 | 提升流程 A/B 各自可回滚，不互相写字段；`linked_character_id` 指向 `knowledge_entries.id` |
| B04 | 同一对角色同一关系类型区间不重叠；冲突 409 |
| B05 | 当前章节视图只显示生效边；全书视图显示全部 |
| B06 | 出场来源三选一且可追溯；删除章节不静默丢失 |
| B07 | 两名角色不串记忆与卡片；结果分角色标注 |
| B08 | 一方失败不拖垮另一方；`partial` 可重试失败方 |
| B09 | 合并前必须作者确认；合并写回走作品锁 |
| B10 | 同场上限 2 人；第三人请求 400 |
| B11 | `duet_groups.graph_version` 与两条任务 `input_summary.graphVersion` 一致；不存在 `context` 字段 |
| B12 | 三个开关各自关闭后行为与当前一致，数据保留 |

## 七、风险与回滚

| 风险 | 应对 |
| --- | --- |
| 双写污染全局档案 | 只写作品覆盖；合并视图只读；审计 `binding_mode_changed` |
| 关系区间重叠 | 排他约束 + 应用层校验；冲突 409 |
| 章节重排使 `valid_range` 失真 | 首版存在时序关系时禁止跨卷重排（400）；事务内重建留作后续 |
| 出场重复建档 | 姓名 + 别名查重；合并可逆 |
| `novelCharacterSchema` `.strict()` 拒绝回写 | 同批加可选 `linked_character_id` / `promoted_at` |
| `input_summary` 全表扫 | GIN 索引；反查走 `duetGroupId` 生成路径 |
| 同场串味 | 独立记忆命名空间；结果分角色；合并确认 |
| 迁移破坏既有唯一键 | 迁移内先删 `uq_character_relations_pair_type` 再建排他约束，down 对称还原 |
| 回滚 | 关闭 `character.bindingV2` / `character.temporalRelations` / `character.duet`，保留数据 |

## 八、硬约束自查

| 硬约束 | 本切片适用性 |
| --- | --- |
| zod 校验 | 适用：新增契约全部走 zod schema，禁用裸 `object` |
| 跨端兼容 | 适用：契约与实体变更同步检查 Web 与桌面共享包；e2e 覆盖两端共用的 API 路径 |
| 双角色互斥、订单状态机、金额整数分、支付幂等 | 不适用：本切片不涉及订单、金额与支付 |

## 九、评审记录

> 评审日期：2026-12-11｜评审人：代理评审（AI 助手）｜维护人确认：待确认｜结论：通过

- 与[RA-3 至 RA-5 技术方案](./角色强化设计-RA-3至RA-5.md) §五 同步；T01 先行，T05 / T06 / T07 可并行。
- 估时 26 人日，关键路径 8 人日；G2 未过不得进入 T04，G4 未过不得进入 T09。
- 性能门禁：`cast` 与合并视图 P95 < 100ms。
- 三个开关独立回滚；迁移 down 必须与 up 同批。

---

*本文为 RA-3 至 RA-5 任务规划，已评审；评审通过后按 G0–G6 推进，T01 先行。*

---

## 十、实施状态

> 状态表按任务卡逐项记录；G 门禁与 DoD 见 §五/§六。T01–T11 已完成，G0–G6 全部通过。

| 任务 | 状态 | 说明 |
| --- | --- | --- |
| T01 | 已完成 | 契约、实体与迁移（4 表 + 区间扩列 + GIN）。G0 通过：四张表结构/约束/索引 e2e 全绿（`ra3-ra5-t01-migration.e2e-spec.ts`，8 用例）；四迁移 down/up 对称（删表、还原 `uq_character_relations_pair_type`、删时序列、去排他约束）；既有 `database` / `writing-database` e2e 回归全绿 |
| T02 | 已完成 | 合并视图服务（`character-profile-binding.service.ts` + `CHARACTER_BINDING_V2` 开关）。G1 通过：单测 14/14（合并优先级、空值不覆盖、只读字段、三种 binding_mode、无绑定行、归属校验 404、开关关闭退化只读全局）；契约单测 7/7；既有角色 e2e 35/35 全绿（开关默认关闭行为一致）；typecheck / lint 全绿 |
| T03 | 已完成 | 差异报告（`getProfileDiff` 七字段 global/instance/effective/source 四值可解释）、来源切换（`setBinding` 记审计 `binding_mode_changed`、写 `previous_snapshot` 快照、merged→instance 不删覆盖）、回滚（`rollbackBinding` 幂等写回并再记审计）。G2 通过：单测 32/32（三态 source、三读取口径、空值不覆盖、切换审计 from/to、覆盖与 clear_overrides、切换幂等、新建绑定 from=null、开关关闭写 404、跨作品 404、回滚对称与幂等）；T03 迁移 e2e 2/2（`previous_snapshot` jsonb 可空、undoLastMigration down 删列 / runMigrations up 恢复对称）；既有角色 e2e 78/78 全绿；typecheck / lint / build 全绿 |
| T04 | 已完成 | F11 写回保持既有行为（`characters.update` linked 分支已只写 `characters.profile_overrides`，不写全局 `knowledge_entries`，故不动）；新建 `character-profile-binding.controller` 四端点（GET profile / GET profile-diff / PUT profile-binding / POST rollback）并注册进 `CharacterModule`。G2 通过：四端点 e2e 7/7（401、写端点开关关闭 404、读端点不受开关影响、合并视图、差异逐字段、切换+回滚、422 校验、跨作品 404）；`character.e2e` 35/35 全绿（F11 回归 + 路由注册无冲突）；契约测试 7/7；typecheck / lint / build 全绿 |
| T05 | 已完成 | 提升流程 A/B 与查重合并。契约 `novelCharacterSchema` 加可选 `linked_character_id` / `promoted_at`，新增 `character-promotion.ts`（预览/确认、create / link_existing / merge、重名候选、流程 B 请求）；`POST /knowledge/novels/:novelId/characters/promote` 预览返回将创建字段与缺失项、确认在单事务内建档或关联/合并并回写 `linked_character_id` / `promoted_at`（幂等）；`POST /works/:workId/characters/appearances` 建 detached 角色行（不写 `linked_character_id`）并可选同批写出场；删除角色档案（软删 / 彻底删 / 旧删）清空 novel 快照链接。G3 通过：单测 15/15、e2e 5/5、契约单测 12/12；回归 `entries.service` / `trash.service` / `character.service` 70/70；typecheck / lint / build 全绿 |
| T06 | 已完成 | 关系时序：`createTemporal` / `listTemporal` / `patchTemporal`（区间归一化、应用层重叠 409 附既有 id、23P01 兜底）、`CHARACTER_TEMPORAL_RELATIONS` 开关（写接口 404）、存在时序关系时禁止跨卷重排（400 `TEMPORAL_RELATIONS_LOCK_REORDER`）。G3 通过：单测 6 + e2e 7 全绿 |
| T07 | 已完成 | 出场表与 `cast`：`chapter_character_appearances` 联合唯一去重 409、软失效行复活、手动来源 `confidence=1`；`GET works/:workId/chapters/:chapterId/cast` 按 `confidence` 倒序再按姓名稳定排序；删除章节软失效不静默丢失。G3 通过：单测 5 + e2e 5 全绿 |
| T08 | 已完成 | RA-3 / RA-4 测试与回归。新增集成 e2e `character-ra3-ra4-integration.e2e-spec.ts`：提升 A → 出场建档 B → 档案绑定 → 合并视图 → 关系时序（区间重叠 409）→ cast 排序全链路；跨作品 404；开关关闭写端点 404、读端点可用、数据保留；未登录 401。修复 `listTemporal` 未校验角色归属导致跨作品读返回 200 空列表（现 404）。全量回归 36 文件 / 341 用例全绿（含 character-map、character-memory、ai-task、profile-card、character-anchor、dedup-union 等 RA-0/1/2 套件）；CI typecheck / lint / build 全绿。G4 通过。口径统一：`cast` 属读接口，不挂 `temporalRelations` 开关（§一「读接口不受开关影响」）；T11 复核后已修正 §一 开关表原「`cast` 端点 404」表述，偏差 D1 关闭 |
| T09 | 已完成 | 任务组与并行运行时：新增 `character-duet.service.ts` / `character-duet.controller.ts` 并注册进 `CharacterModule`，`CHARACTER_DUET` 开关（默认关闭时两端点 404）。`createGroup` 校验 2 人上限（第三人 / 单人 / 同角色重复 400，归档角色 409，跨作品 404）、写 `duet_groups`（`graph_version` 由作品 / 章节位置与正文版本 / 两名角色资料版本派生）与两条 `ai_tasks`；关联三字段 `duetGroupId` / `characterId` / `graphVersion` 一律写 `input_summary`，不写 `context`。每条任务复用 RA-2 `resolveForGeneration` 单独解析自身记忆、人设压缩卡与当前章节生效关系边，快照存 `input_summary.duet_injection`，两名角色不共享注入结果；`GET /works/:workId/duet/groups/:id` 按 `character_ids` 顺序返回任务并按 `characterId` 标注结果。G5 通过：e2e 6/6（401、开关关闭 404、第三人/单人/同角色 400、跨作品 404、`graph_version` 与两条任务一致、无 `context`、记忆/卡片互不串、关系只带当前章节生效边）；角色域 e2e 回归 29/29 全绿；typecheck / lint / build 全绿。备注：本卡只建组与注入快照，任务保持 `queued`；实际并行执行、失败隔离、重试与作者确认合并由 T10 接入 |
| T10 | 已完成 | 合并、失败隔离与重试。运行时回写钩子 `recordTaskResult` / `recordTaskFailure`（结果按 `characterId` 与来源任务标注，写 `input_summary.duet_result`），任务组状态机 `running → partial / failed`（一方失败另一方结果保留，不自动合并）；`retryFailed` 只重建失败方任务（复用同一 `duetGroupId` / `graphVersion` 与注入快照，成功方结果不动）；`POST /works/:workId/duet/groups/:id/merge` 要求 `confirmed=true`，锁任务组行 + 章节行（作品写入路径锁）后建 AI 修订集（`ai_set=true`、单操作已接受）并写回正文，合并结果标 `characterId` 与来源任务；同一非空 `anchor_pid` 两角色都有结果时返回 409 冲突清单，契约新增可选 `selected_character_ids` 由作者选择（不自动取舍）；合并后重复合并 409。G5 通过：e2e 7/7（401、开关关闭 404、未确认 400、无结果 409、partial 保留成功方、只重试失败方、合并写回版本 +1 与修订集、冲突清单 + 作者选择、跨作品 404）；契约单测 5/5；T09 e2e 6/6 与 RA-3/RA-4 集成 4/4 回归全绿；typecheck / lint / build 全绿 |
| T11 | 已完成 | 测试矩阵、性能与文档回滚演练。新增 `bench/character-binding-search.bench.ts`（固定 id 先清理再插入，幂等可重复）：200 角色 / 500 关系 / 1,000 出场下 `cast` P95=12.6ms、合并视图 P95=7.9ms（门禁 ≤ 100ms，PASS）；全量 API e2e 41 文件 / 343 用例全绿（含 M3a / M3b / M3c-2 生成与角色版图链路、RA-0/1/2 既有套件）；三个开关逐个关闭演练留痕见 [RA-3 至 RA-5 回滚演练记录](../07-上线与运维/RA-3至RA-5-回滚演练记录.md)（绑定退化只读全局、关系写 404 且区间忽略、同场三端点 404，数据均保留；偏差 D1 已按「读接口不受开关影响」修正 §一 口径并关闭）；docs/README 与 02 索引同步为「已交付」。G6 通过：链接可解析、演练留痕、CI typecheck / lint / build 全绿 |