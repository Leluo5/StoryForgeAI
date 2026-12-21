# 《M3c-11-剧情强化P1前半程》功能交付档案

> 状态：✅ 已交付（T01–T08，2026-12-17；三开关与 404 门禁已于 2026-12-18 补齐） · 评审：已评审（有条件，2026-12-02）
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：功能交付档案分册索引
> 所属：[功能交付档案总索引](../README.md)
> 方向来源：[剧情强化方向](../../01-产品与设计/剧情-卷P1-方向与总设计.md#part-p1-direction) §2.8–§2.10
> 设计真源：[剧情强化设计（§2.8–§2.13）](../../01-产品与设计/剧情-卷P1-方向与总设计.md#part-p1-28)（v0.2，2026-12-02 评审修正）
> 排期登记：W25a（[未开始任务实施顺序](../../03-规划与路线/未开始任务实施顺序-2026-11-29.md)）

---

## 一、档案说明

本档案把剧情 P1 前半程三项能力合并为一个交付切片，编号 **M3c-11**（接 M3c-10）：

- **§2.8 伏笔台账（F1）**：`plot_foreshadows` + `plot_foreshadow_events`（append-only）。
  单作品硬上限 500 条；逾期按全书跨卷最大章节 `position` 实时计算（含空章与未发布章，重排即时生效）；
  章节删除只置空 `chapter_id` 并保留标题快照；只有 `abandoned` 可删除。
- **§2.9 时间线视图（F2）**：只读聚合章节 / 节点 / 关系 / 伏笔事件，排序轴为章序；
  区间同时支持章节 id 与 position（有 id 且可解析时优先）；无章节归属进 `undated`（最多 200 条）；
  不解析 `attributes.time_point` 为日期。
- **§2.10 一致性检查（F3）**：`consistency_runs` / `consistency_findings` / `consistency_ignore_stats`；
  首版 6 条确定性规则全做，检查请求可传 `rules` 子集实现按规则分批灰度；
  忽略必须填原因，计数按作品保留、不随 run 清理；run 保留最近 50 次 / 90 天。

**三开关补记（2026-12-18，v1.1）**：`plot.foreshadow` / `plot.timeline` / `plot.consistency` 与对应 404 门禁已补齐——
服务端 `PLOT_FORESHADOW` / `PLOT_TIMELINE` / `PLOT_CONSISTENCY` 在 `apps/api/src/config/env.ts` 默认关，
前端同名开关在 `apps/web/src/editor/feature-flags.ts` 默认关；关闭态对应端点返回 404
（`PLOT_FORESHADOW_DISABLED` / `PLOT_TIMELINE_DISABLED` / `PLOT_CONSISTENCY_DISABLED`），数据保留、重开即恢复。
原「三开关设计除外，等用户单独给方案」的交付结论保留为历史记录；本次只加门禁，未改数据模型与接口形状。

## 二、产品口径落地（11 条）

| # | 口径 | 落地位置 |
| --- | --- | --- |
| 1 | 一致性入口：工作台「体检」与剧情面板两处，共用同一页面 | 右栏新增「一致性」页签；`plot` 面板与 `health` 面板各加一个入口按钮，均 `switchPanel('consistency')` |
| 2 | 6 条规则全做，按规则分批灰度 | `consistencyCheckRequestSchema.rules` 子集 + `run.rules` 记录本次规则 |
| 3 | 「标记伏笔」先放右键菜单/检查器 | 节点检查器「伏笔」区块 → 切到伏笔面板并带 `node_id`（W26 统一入口） |
| 4 | 逾期按全书跨卷最大章序，含空章 / 未发布章，重排即时重算 | `ForeshadowService.buildView` + `overdueOf`，不落库 |
| 5 | 时间线区间支持 id 与 position，有 id 优先 | `TimelineService.resolveRange`（id 解析失败回退 position） |
| 6 | `relation_interval_overlap` 同类型按 type_id 或标签任一相同 | `sameRelationType` |
| 7 | `node_without_anchor` 不报 `manual_detach` 节点 | `findNodeWithoutAnchor`：`manual_detach` 视为作者有意解除，该节点不产生 finding |
| 8 | `chapter_empty` 图片章节不算空章 | `isChapterDocumentEmpty`：text 或 image 任一即算有内容 |
| 9 | ignored 计数单独按作品统计，不随 run 清理 | `consistency_ignore_stats`（PK `work_id + rule_code + fingerprint`） |
| 10 | 伏笔 500 条硬限制，界面引导清理 | 服务层事务内 count → 409 `FORESHADOW_LIMIT`；面板显示 `n / 500` 并禁用新增 |
| 11 | 作品备份边界按现实现 | 复用 M3c-10 `work_backup`，本切片不改备份边界 |

## 三、迁移与契约

| 项 | 内容 |
| --- | --- |
| 迁移 `1762800002100-plot-foreshadows` | `plot_foreshadows`（work CASCADE / node SET NULL / chapter SET NULL，importance/status CHECK）、`plot_foreshadow_events`（chapter SET NULL + 标题快照），4 条索引 |
| 迁移 `1762800002200-consistency-checks` | `consistency_runs`（scope/status CHECK）、`consistency_findings`（`UNIQUE(run_id, rule_code, fingerprint)` + severity/status CHECK）、`consistency_ignore_stats`，4 条索引 |
| 契约 | `foreshadow.ts` / `timeline.ts` / `consistency.ts`（含规则常量、严重度表、保留策略常量），单测 13 |

## 四、接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET / POST | `/works/:workId/foreshadows` | 列表（status / chapterId / overdue / q）；创建伏笔 + 首条 planted 事件 |
| PATCH / DELETE | `/works/:workId/foreshadows/:id` | 改标题/摘要/重要度/计划回收章；仅 `abandoned` 可删（否则 409） |
| GET / POST | `/works/:workId/foreshadows/:id/events` | 事件时间轴；追加强化/回收/放弃（放弃必须带说明） |
| GET | `/works/:workId/timeline` | 只读时间线（fromChapter/toChapter/fromPosition/toPosition/kinds/characterId） |
| POST | `/works/:workId/consistency/check` | 启动检查（scope + rules 子集） |
| GET | `/works/:workId/consistency/runs` | 历史检查（默认 20，最多 50） |
| GET | `/works/:workId/consistency/runs/:runId/findings` | 结果（可按 status 过滤） |
| PATCH | `/works/:workId/consistency/findings/:findingId` | `ignored`（必须带原因）/ `fixed` |
| GET | `/works/:workId/consistency/ignore-stats` | 作品级忽略计数（跨 run 保留） |

## 五、前端入口

- 右栏页签：`伏笔` / `时间线` / `一致性`；`plot` 面板顶部「剧情强化入口」三按钮。
- 节点检查器：选中节点后出现「伏笔」区块 →「标记伏笔」。
- 一致性页：规则勾选（分批灰度）、结果按规则分组、跳转、忽略（需原因）、修复、历史与忽略统计。

## 六、验证

真实 PostgreSQL 16 + Redis 8 实测：

- 契约 41 文件 / 442 通过；API 全量见 [03-验证结论](./03-验证结论.md)；
- 新增 API 单测 4 文件（33 用例）与 e2e 1 文件（4 用例）；
- web 全量 196 文件 / 1527 通过；lint / typecheck / build 通过；
- 隔离库 `1762800002100` / `1762800002200` up → down → up 通过；
- 三开关补齐后新增/调整测试：`apps/api/src/config/w25a.switches.test.ts`、`apps/api/test/w25a-consistency.e2e-spec.ts`（开关开/关两态）、`apps/web/src/editor/w25a-flags.test.ts` 与 `workbench-page.test.tsx` 关闭态入口用例，详见 [03-验证结论](./03-验证结论.md) §五。

## 七、相关文档

- [01-需求澄清](./01-需求澄清.md)：范围、11 条口径、待决项
- [02-技术方案](./02-技术方案.md)：数据模型、规则实现、端点与前端接入
- [03-验证结论](./03-验证结论.md)：门禁数字与迁移验证
