# 《M3c-10-剧情强化P2后半程》功能交付档案

> 状态：✅ 已交付（T01–T09，2026-12-17；三开关默认关闭，待按作者灰度） · 评审：已评审（有条件，2026-12-02）
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：功能交付档案分册索引
> 所属：[功能交付档案总索引](../README.md)
> 方向来源：[剧情强化方向](../../01-产品与设计/剧情-卷P1-方向与总设计.md#part-p1-direction) §2.11–§2.13
> 设计真源：[剧情强化设计（§2.8–§2.13）](../../01-产品与设计/剧情-卷P1-方向与总设计.md#part-p1-28)（v0.2，2026-12-02 评审修正）
> 排期登记：W25b（[未开始任务实施顺序](../../03-规划与路线/未开始任务实施顺序-2026-11-29.md)）

---

## 一、档案说明

本档案把剧情的 P2 后半程三项能力合并为一个可交付切片，编号 **M3c-10**（接 M3c-9 章节导航）：

- **§2.11 锚点后半程（F4）**：补「何时失效、能否重挂、谁改的」。
  `plot_node_text_anchors` 增 `invalidated_at` / `last_verified_at` / `verified_chapter_version`；
  新增 `plot_anchor_events`（`validate` / `invalidate` / `rebind` / `detach`，append-only）；
  章节保存后防抖 2 秒校验（每章一个 job）、打开节点详情惰性校验；段落缺失标 `invalid` 不删除，
  段落恢复同 pid 自动回 `active`，手工解除保留行与事件；重挂/解除/批量（≤100）四端点。
- **§2.12 草稿可追溯（F5）**：新增 `chapter_draft_origins`，按段落 pid 记录
  `manual` / `ai_task` / `revision_set` / `import` / `rewrite` 来源与版本区间；
  写入点三处：接受 AI 修订（`ai_task` + 任务 id）、手工保存（只给新增/文本变化段落写 `manual`）、
  Markdown 导入（整章 `import` + 批次 id）；两个只读端点（当前来源 / 历史链）。
  不复制正文、不保存 prompt；无记录显示「未知」。
- **§2.13 作品备份（F6）**：新增 `work_backups` 与 `.sfwork` 整包
  （`manifest.json` + `data/*.ndjson`，包级 sha256 + 逐文件 checksum）；
  范围含作品/卷/章节正文、剧情树与版本、锚点与事件、角色/别名/关系/成长/出场、
  作品域知识条目与引用、草稿来源；恢复默认 dry-run，确认后恢复到新作品并做 id 重映射，
  不覆盖现有作品；10 分钟签名下载，保留最近 3 份 / 30 天，单包 ≤500MB。

三项均不让 LLM 进同步路径；写入边界为 additive 新表/新列，不改 `chapters.document` 语义、
不改 `plot_nodes` / `plot_links` 语义；全部 fail-open：校验、来源写入、备份失败都不阻断写作与生成。

## 二、篇章导航

| 编号 | 篇章 | 内容概要 | 状态 |
| --- | --- | --- | --- |
| 01 | [需求澄清](./01-需求澄清.md) | 三项能力、D01–D12 决策、边界与验收口径 | 已确认 |
| 02 | [技术方案](./02-技术方案.md) | 三次迁移、三段契约、服务与端点、三开关、安全与失败策略 | 已实施 |
| 03 | [任务规划](./03-任务规划.md) | T01–T09、门禁 G1–G5、实测证据与偏差记录 | 已完成 |

## 三、交付清单

| 层 | 交付物 | 位置 |
| --- | --- | --- |
| 契约 | 锚点生命周期段 | `packages/contracts/src/plot-anchor-lifecycle.ts` |
| 契约 | 草稿来源段 | `packages/contracts/src/draft-origin.ts` |
| 契约 | 作品备份段 | `packages/contracts/src/work-backup.ts` |
| 迁移 | 锚点生命周期 | `1762800001800-plot-anchor-lifecycle` |
| 迁移 | 草稿来源 | `1762800001900-chapter-draft-origins` |
| 迁移 | 作品备份 | `1762800002000-work-backups` |
| 后端 | 锚点生命周期 | `apps/api/src/plot/plot-anchor-lifecycle.service.ts` / `.controller.ts` |
| 后端 | 草稿来源 | `apps/api/src/revision/draft-origin.service.ts` / `draft-origin.diff.ts` / `.controller.ts` |
| 后端 | 作品备份 | `apps/api/src/backup/work-backup.service.ts` / `.controller.ts` / `.module.ts` |
| 前端 | 失效重挂/解除接线 | `apps/web/src/plot/plot-anchor-list.tsx`、`plot-anchor-lifecycle-client.ts` |
| 前端 | 段落来源小标 | `apps/web/src/editor/draft-origin-badge.tsx`、`draft-origin.ts`、`editor-pane.tsx` |
| 前端 | 作品备份弹窗 | `apps/web/src/works/work-backup-dialog.tsx`、`work-backup-client.ts`、`works-page.tsx` |
| 开关 | 后端默认关 | `PLOT_ANCHOR_LIFECYCLE` / `PLOT_DRAFT_TRACE` / `WORK_BACKUP` |
| 开关 | 前端默认关 | `plot.anchorLifecycle` / `plot.draftTrace` / `work.backup` |

## 四、评审条件落实

设计 v0.2 的评审修正项逐条落实：

| 条件 | 落实 |
| --- | --- |
| 伏笔/事件外键删除策略 | 本切片不含伏笔；锚点事件随锚点/章节 `ON DELETE CASCADE`，`detach` 保留行不删，避免事件外键悬空 |
| 时间线节点去重与索引 | 本切片不含时间线（W25a 范围） |
| 一致性规则去掉未定义「节点 active」 | 本切片不做一致性检查（W25a 范围） |
| 锚点章节删除沿用 CASCADE 并记审计 | 未新增删除路径；既有 CASCADE 不变，生命周期校验只标失效不建孤儿行 |
| 草稿来源补手工保存段落 diff | `changedParagraphPids` 段级对比，只给新增/文本变化段落写 `manual`，未变段落保留原来源 |
| 备份补 `work_backups` 记录表与下载 TTL | `work_backups` + 10 分钟签名 URL，`file_key` 不对外返回 |
| 备份边界「导出 ≠ 备份」 | 既有树导出不变；`.sfwork` 包含版本与锚点，验收用例覆盖 |
| 全部 fail-open | 校验失败只记日志（`catch(() => undefined)`）、来源写入失败写 `origin_write_failed` 审计、备份失败落 `failed` 状态 |

## 五、验证结论（2026-12-17）

- 契约：38 文件 / 429 用例全绿（新增 3 文件 / 18 用例）。
- API：全量 263 文件 / 2532 用例全绿（真实 PostgreSQL 17 + pgvector 0.8.0、Redis）。
  新增覆盖：锚点生命周期 6 用例、草稿来源 6 用例、作品备份 6 用例、迁移隔离库 3 用例、灰度 e2e 2 用例、开关默认值 2 用例。
- Web：193 文件 / 1517 用例全绿（新增 5 文件 / 16 用例）。
- `lint`（tsc）×6 包通过，`build` 通过。
- 迁移总数 70；隔离库对 1800/1900/2000 执行 up → down → up 通过，约束与索引随建随删。

## 六、灰度与回滚

| 开关 | 默认 | 关闭态行为 |
| --- | --- | --- |
| `PLOT_ANCHOR_LIFECYCLE` | 关 | 四个生命周期端点 404；既有锚点 CRUD 与惰性判定保持原行为，不写时间戳与事件 |
| `PLOT_DRAFT_TRACE` | 关 | 来源两端点 404；保存/接受修订/导入不写 `chapter_draft_origins` |
| `WORK_BACKUP` | 关 | 备份六端点 404；树导出与既有作品接口不变 |

回滚：单开关关闭即可停止新行为，已写入的事件/来源/备份记录保留不清理；结构回滚按迁移逆序
`2000 → 1900 → 1800`，`work_backups` 与 `chapter_draft_origins` 为新增表，`down` 只丢本切片数据。

## 七、已知限制

- 备份生成在请求内完成（`queued → running → succeeded` 状态落库），大作品建议后续接队列异步化；单包上限 500MB 已兜底。
- 恢复不随包携带 AI 任务/修订集本体，草稿来源保留类型但 `source_id` 置空并在摘要标「来源缺失」，不伪造来源。
- 角色关系恢复不回填 `valid_range`（区间由章节区间重算），成长事件 `arc_stage_id` 置空（弧光段未随包）。
- 角色头像等附件不在包内（`attachments/` 未实现），恢复后 `avatar_asset_id` 置空，需重新上传。
- 全局知识库正文不入包（评审条件 §11.3）：只保留引用与标题快照，跨账号恢复时引用显示「未恢复」。
- 草稿来源仅回答「谁写的」，不做分支编辑与回滚；回滚仍走既有版本快照。
