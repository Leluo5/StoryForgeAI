# 功能交付档案 · 变更记录

> 性质：历史档案（只读，不再追加）
> 来源：`docs/04-功能交付档案/README.md`（迁移时点 v2.96，2026-12-20）
> 范围：版本流水 **103 条**（v1.5–v2.96，2026-11-29–2026-12-20）、发布登记流水（含 2026-12-20 状态快照）
> 现行入口：[功能交付档案索引](./README.md)
> 口径：逐条原文迁移，未改写、未合并；同目录 `./` 相对链接保持不变
> 说明：发布登记部分保留原始表结构与行序，不做重排

---

## 一、版本流水（v1.5–v2.96）

### 2026-12-20

- v2.96（2026-12-20）M6 06 号回滚文档升 **v1.3**（基线 main `7352cbe`，纯文档）：R1「关开关」首选路径改为**热更新吊销 + `POST /runtime-flags/reload`**（不重启），写明实测生效时延（reload <300ms、无 reload 时 ≤5s TTL）与审计行（`revoke` / `reload`），env 重启路径降为兜底并注明触发条件（`RUNTIME_FLAGS_ENABLED` 未启用或整体回退）；前置条件指向上线检查单 13a（`OWNER_IDS` 非空）。
- v2.95（2026-12-20）M-Ed-1/2 与 M-Ed-6 **验收签收落档**（基线 main `45a0d7b0`，纯文档，只追加不改旧记录）：[M-Ed-1/2 档案](./M-Ed-1-2-选区菜单与AI内联/README.md) 升 v1.4——新增 §八 验收签收（交付范围、证据链、四条已知限制原样列入、**带条件签收**：真实模型预发走查未做、`editor.aiMenu`/`editor.selectionBar` 按产品 2026-12-02 决定保持关闭），§六 状态表加签收行，状态改「已验收（带条件）」；[M-Ed-6 档案](./M-Ed-6-正文批注与知识引用/README.md) 升 v1.5——§五 之后新增 §六 验收签收（**范围含 #53 导入引用自动收录**、五条已知限制），§四 变更记录加行，状态改「已验收」；两份均由维护人**乐洛 2026-12-20** 签署「同意按上述范围与已知限制签收」。材料与放量口径见 [签收材料](../07-上线与运维/签收材料-M-Ed-1-2与M-Ed-6-2026-12-20.md) 与 [灰度放量计划](../07-上线与运维/灰度放量计划-2026-12-20.md)（v1.0，批次 4 / 批次 3+4）。
- v2.94（2026-12-20）W1–W4 缺口闭环回写（基线 main `8232ecd`，纯文档）：5c 章内角色称呼一致性前端收尾已交付（PR #56：改读服务端一致性结果、按 `paragraph_pid`/`offset`/`length` 精确跳转、忽略走 `GET/PUT/DELETE .../consistency/ignores` 并可解除与折叠「已忽略 N 条」、忽略键去 `offset` 且兼容历史记录），与后端 #1–#3（PR #55）合为完整闭环；同步 [技术方案](../02-技术与架构/已交付技术设计-卷T2-编辑器技术.md#part-t2-w14) v1.3（§六 缺口表统一为「已补齐 / 维持不做」并注 PR 落点与默认关开关）与 [未完成功能盘点](../03-规划与路线/未完成功能盘点-2026-12-18.md) v1.3（B-3 改「已交付」、#4/#5 写明已拍板不做/暂不动及依据）。既有 04 档案状态不变，无代码与迁移改动。
- v2.93（2026-12-20）W1–W4 遗留后端缺口 #1–#3 落地（基线 main `e6d66ca`，按 [W1–W4 后端缺口契约口径方案](../02-技术与架构/已交付技术设计-卷T2-编辑器技术.md#part-t2-gap) v1.0 拍板口径实施）：①契约 `CONSISTENCY_RULE_CODES` 增 4 条角色称呼码、`CONSISTENCY_RULE_VERSION` v1→v2、`entity_id` 放开为可空；②`ConsistencyFinding` 增 `paragraph_pid` / `offset` / `length`（可空）与 `suppressed`；③同一条迁移 `1762800002600-consistency-character-rules` 新建 `consistency_ignores`（状态/原因/可解除）并幂等回填历史 `ignore_stats`，down 注明 `entity_id` 恢复 `NOT NULL` 的不可逆点；④四条角色称呼规则抽到 `@storyforge/editor-schema` 共享纯函数（web 保留本地降级），服务端 `collectCandidates` 增角色分支、`GET/PUT/DELETE works/:workId/consistency/ignores` 三端点与跨 run 抑制（`PLOT_CONSISTENCY_CHARACTER_RULES` / `PLOT_CONSISTENCY_IGNORES` 默认关，关闭回到 v1 行为）；补契约、共享规则、服务与 e2e 用例。**#4 批量替换端点、#5 位置云同步维持不做**；前端改读服务端、正文跳转与「已忽略 N 条」折叠另立任务，不在本次范围。既有 04 档案状态不变。
- v2.92（2026-12-20）同一 PR 追补 A-5 收录口径（维护人定）：导入命中全局知识条目时，除落 `knowledge_text_citations` 外同事务调用 `KnowledgeRefsService.ensureRefForEntry`（`origin='citation'`）把条目自动收录进作品库，与 M-Ed-6 §5.1 的 reference/excerpt 自动收录一致；本作品库条目已在书架不重复建引用、未命中不收录、重复导入按 `(work_id, entry_id)` 幂等；`KnowledgeRefsService` 由 writing 模块提供实例（不引入知识库整模块队列/worker，不复制快照逻辑）；`work-import.service.test.ts` 真实库用例 3 → 5 条（新增收录与幂等）。

### 2026-12-19

- v2.91（2026-12-19）盘点 A 部分三处小件补齐（基线 main `2539ceb`）：①M3c-13 生成态条带（`workbench/generation-strip.tsx`，右栏页签条上方一行：进度点 + 任务名 + 已用时长 + 进度，超 5 秒「仍在生成」，失败红色角标展开错误并可进生成面板重试，完成确认条「查看结果 / 忽略」；生成面板可见时让位；复用 `listAiTasks` / `subscribeTaskEvents`，无新增接口与开关）；②M-Ed-7 T08 导入知识引用块（正文 `[[kb:条目标题]]`，`knowledge-citation-blocks.ts` 哨兵定位段落，`work-import.service.ts` 同事务落 `knowledge_text_citations` 并移除标记，未命中保留原文；契约补 `citation_count` / `unresolved_citations`，无新增迁移）；③M3c-3 知识库筛选 URL 记忆补齐（`knowledge-manager.tsx` 的 `tag` / `sort` / 自定义 `time_from` / `time_to` 还原与写回）；新增 `generation-strip.test.tsx`（8）、`knowledge-citation-blocks.test.ts`（5）、`work-import.service.test.ts` +3 真实库、契约 +1、知识库管理 +2；web 全量 261 文件 / 1876 用例、契约与 web typecheck 通过，API 全量待 CI。

### 2026-12-18

- v2.90（2026-12-18）M3c-14 粒度交互缺口补齐：剧情画布/节点列表右键菜单（`plotNode` 组：作为推衍起点 / 起草本章 / 查看锚点；起草本章复用 W17 T08 端点，结果只进修订集）、编辑器段落把手（悬停顶层段落/标题，点击 `paragraph` 组、拖动重排顶层块）、章节右键「导出章节 Markdown」（复用 `GET /chapters/:chapterId` + `editor-schema` 本地序列化与 Blob 下载，未新增导出端点）；三项均受 `editor.selectionGranularity` 控制，关闭时行为不变；新增 4 个测试文件 + granularity 增 3 条，web 全量 225 文件 / 1724 用例、typecheck 通过；未改 `apps/api`、`packages/contracts` 与迁移。
- v2.89（2026-12-18）M3c-11 剧情 P1 前半程三开关与 404 门禁补齐：`PLOT_FORESHADOW` / `PLOT_TIMELINE` / `PLOT_CONSISTENCY` 在 `apps/api/src/config/env.ts` 默认关，关闭态伏笔 5 端点、时间线 1 端点、一致性 4 端点（含忽略统计）返回 404 `PLOT_*_DISABLED`；前端 `plot.foreshadow` / `plot.timeline` / `plot.consistency` 同名登记、默认关，关闭时入口与页签不渲染、深链只提示未开启；只加门禁，不改数据模型与接口形状，**无新增迁移**；补 env 开关单测、w25a e2e 开关开/关两态与 web 开关/关闭态入口用例；[M3c-11 档案](./M3c-11-剧情强化P1前半程/README.md) 01/02/03 升 v1.1。版本顺推 v2.88 / v4.35 / v3.29 / v4.22。
- v2.88（2026-12-18）按交付实际修正 §四 状态口径：M3c-6 改为 T01–T25 全部交付（2026-12-16 收口）、M3c-8 改为 T01–T09 全部交付（2026-12-17，四开关默认关闭）、M-Ed-6 改为已交付（T01–T10，2026-12-17）；§一 清单与各分册正文不动，仅同步索引状态；M-Ed-1/2 状态由「已实现，待验收」统一为「已交付、待维护人签收」，与 [M-Ed 正文编辑器优化](./M-Ed-正文编辑器优化/README.md) 母档案口径一致；版本历史保留。

### 2026-12-17

- v2.87（2026-12-17）M6 全量回写：B1 T01–T05 已交付（`apps/api/Dockerfile`、`apps/web/Dockerfile`、`infra/docker-compose.release.yml` 含独立 migrate job、`infra/nginx/storyforge.conf` 同源反代、`infra/release.env.example`、`/api/v1/health/ready` 与 `/api/v1/ops/metrics`，打包入口更正为 `dist/apps/api/src/main.js`）；新增 04–07 物料（cutover 手册、上线检查单、五级回滚演练脚本、观察期与交接模板）；M6 状态定为「物料备齐、未上真机」，O3–O6、Edge/Safari、官方浏览器复跑、Docker build 与 compose 冒烟、域名 TLS 统一标「待真机/预发」；M-Ed-6 两条 P1（批注面板对比度 6.78:1 / 7.30:1、命令面板空态选择器）与 CI 82/83 → 全绿证据一并入档。版本顺推 v2.87 / v4.34 / v3.20 / v4.21。
- v2.86（2026-12-17）M6 上线发布建档（骨架）：新增 [M6-上线发布](./M6-上线发布/README.md)（01 范围与进入条件 / 02 技术方案 / 03 任务规划）；默认发布形态「单机 Compose + 独立迁移 job + 允许短暂停机」（依据总体架构方案），K8s 与启动时迁移列为 O1/O2 待确认；C1–C6、12 条上线门禁、五级回滚与 13 项材料清单均映射到 T01–T14 与责任方；SLO 与放量（O3）、环境清单（O4）、模型灰度名单（O5）、zod 依赖例外（O6）、观测栈（O7）待确认；本轮只建档案骨架，不改产品代码。
- v2.85（2026-12-17）M-Ed-6 正文批注与知识引用交付：T01–T10 全部完成，四份档案升版并标「已交付」（README v1.3 / 01 v1.2 / 02 v1.3 / 03 v1.4）；G1–G4 通过（G3 唯一问题为 E2E 选择器，已由 `acb67a2` 修正、仅定位、待 CI 复跑）；3 条 Playwright 实测关开关零请求、灰度关闭提示、边注点与四类筛选跳转通过；体积门禁单条 ≤1KB、500 条 ≤1MB；后端灰度 `ANNOTATION_LAYER` 作者/作品白名单，未命中 503 `ANNOTATION_LAYER_DISABLED`；两处实现差异：选区右键「引用知识」改为面板「引用知识到当前段落」、性能门禁改用 P95。版本顺推 v2.85 / v4.32 / v3.18 / v4.19。
- v2.84（2026-12-17）M3c-14 选区 P1/P2 实现收口：档案目录统一为 [M3c-14 选区菜单P1P2](./M3c-14-选区菜单P1P2/README.md)（并入原「选区强化」规划稿，避免同号双档）；T01–T07 实现为设定词索引（`GET /works/:workId/knowledge/index` 合并知识条目与设定集 + 标签）、人名索引（`GET /works/:workId/characters/index`，最近出场只投影 `chapter_character_appearances`）、服务端 30s 进程内缓存 + 前端 localStorage 兜底、本地语义分类器（阈值 0.6/0.7、>5000 字跳过）、实体联动与同名纠正、粒度注册表与章节右键一致性检查（接 W25a `scope=chapter`）、耗时短/中/长与一次性提示；同步修正 W20 负反馈冷却为 UTC+8 自然日；**无新增迁移**（只读投影 + 进程内缓存，迁移仍 73 条）；契约 42/453、API 272/2612、web 209/1598 全绿，lint/build 通过；偏差见档案（剧情节点右键、段落把手、章节导出未接线）。
- v2.83（2026-12-17）W27 M-Ed-6 正文批注与知识引用开工：分册 README 与 03 状态由「复审通过，待维护人确认」改为「实施中（2026-12-17）」；本索引 M-Ed-6 行同步为实施中；T01–T10 与 18.5 人日口径不变。
- v2.82（2026-12-17）M3c-14 选区菜单 P1/P2 交付回写：T01–T07 全部完成，档案终稿见 [M3c-14 选区菜单P1P2](./M3c-14-选区菜单P1P2/README.md)（01 需求 / 02 技术方案 / 03 验证结论）；设定词索引合并知识条目与设定集、人名索引最近出场只投影 `chapter_character_appearances`、服务端 30s 缓存 + 前端 localStorage 兜底、语义分类器阈值 0.6/0.7 且 >5000 字跳过、实体联动与同名纠正、粒度注册表与章节右键一致性检查（接 W25a）、耗时短/中/长；四开关 `editor.selectionSemantic` / `editor.selectionEntity` / `editor.selectionGranularity` / `editor.selectionDiscoverability` 默认关；同步修正 W20 负反馈冷却为 UTC+8 自然日；**无新增迁移**（73 条）；契约 42/453、API 272/2612、web 209/1598 全绿，lint/build 通过；边界：剧情节点右键、段落把手、章节导出未接线。
- v2.81（2026-12-17）W22 选区 P1/P2 立项为 [M3c-14 选区菜单P1P2](./M3c-14-选区菜单P1P2/README.md)（接 M3c-13；设计 v0.1 已评审、维护人 2026-12-02 已确认）：四切片（语义化/实体联动/粒度扩展/可发现性）+ 产品七条口径（设定词索引合并、服务端为主缓存、最近出场沿用出场表、耗时只显示短/中/长、一致性检查接 W25a、阈值 0.6/0.7 可配置、>5000 字跳过语义与跨段）；T01–T07 共 12 人日；W27（M-Ed-6 正文批注）排在 W22 之后启动；本轮只补档案与索引，不新增产品代码。
- v2.80（2026-12-17）M3c-12 命令面板交付回写：T01–T07 全部完成（7 次中文提交，前端分支 `trae/agent-1b624bdaef75769a`，本地未推送），分册 README/01/02/03 升 v1.1；实际落点 `workbench/commands/app-commands.ts`（12 条 `app.*`）、`palette-items.ts`（归一化/打分/上限/最近使用）、`command-palette.tsx`、`use-command-palette.ts`、`editor/command-bridge.tsx`，`registry.ts` 新增 `createEditorCommandRegistry()` 并让右键菜单复用（签名与行为不变），`feature-flags.ts` 增 `palette.enabled`（默认关，关闭无监听无入口）；门禁：web 全量 181 文件 / 1528 用例、typecheck、build 全绿，`tests/e2e/m3c12-command-palette.spec.ts` 依赖 DB/Redis 待 CI；未改 `apps/api`、`packages/contracts` 与 M-Ed-4 键位表。编号与 M3c-13（W20 右侧面板）互不冲突；**版本以 docs 分支顺推**为 v2.80 / v4.27 / v3.13 / v4.14，前端分支旧基线（索引 v2.67 / docs README v4.14 / 路线图 v2.8 / 实施顺序 v4.10）不采纳。
- v2.79（2026-12-17）W20 右侧面板七项交付为 [M3c-13 右侧面板强化](./M3c-13-右侧面板强化/README.md)（T01–T08）：右栏收口为推荐/角色/生成/待处理/知识五身份，默认 `recommend`；旧深链一次性重定向（chapter→章节树、agent→创作工具+生成、plot→中央剧情页签、revision/version/comment/todo→待处理分组）；负反馈三档 0.8/0.5/0.3，同类型连续忽略 3 次自第 3 次当天起算 7 天冷却（迁移 `1762800002300-recommendation-feedback`，降权进打分、缓存键含反馈指纹）；角色卡最近出场改以 `chapter_character_appearances` 为权威（新增 `GET /works/:workId/characters/:characterId/appearances`）；待处理计数复用 W21 `/navigation` 并做 60 秒客户端缓存；按面板记忆宽度/滚动；`Ctrl+Alt+方向键` 默认开启可关闭、输入框不拦截；剧情检查器与 W25a 三入口移至中央剧情页签；契约 41 文件 / 447、全量 API 270 文件 / 2604、web 203 文件 / 1554 全绿，lint/build 通过，迁移 73 条；隔离库 2300 up/down/up 通过。
- v2.78（2026-12-17）W26 命令面板立项为 [M3c-12 命令面板](./M3c-12-命令面板/README.md)（接 M3c-11；设计 v1.0 已确认，五项拍板见设计 §13.3）：新增 [01 需求澄清](./M3c-12-命令面板/01-需求澄清.md)（七组切片、CMD-01–CMD-10、七条 Out of Scope、八项范围决策与 O1–O4）、[02 技术方案](./M3c-12-命令面板/02-技术方案.md)（`palette.enabled` 默认关；编辑器命令复用 `createCommandRegistry`/`EditorCommand` + `command-bridge.tsx`，应用命令 `app-commands.ts`，动态章节项 `palette-items.ts`，面板 `command-palette.tsx` 挂 `WorkbenchPage` 顶层；打开冻结上下文并校验 `chapterId`/`baseVersion`；多页签只对 active 页签生效）、[03 任务规划](./M3c-12-命令面板/03-任务规划.md)（T01–T07 共 12.5 人日、七车道、G1–G4 汇合点、CMD 覆盖矩阵）；**无后端接口与数据库迁移**，回滚为隐藏入口 + 移除键位监听；本轮只补档案与索引，不新增产品代码。
- v2.77（2026-12-17）W25a 剧情 §2.8–§2.10 交付为 [M3c-11 剧情强化P1前半程](./M3c-11-剧情强化P1前半程/README.md)（T01–T08）：伏笔台账（迁移 `1762800002100-plot-foreshadows`，`plot_foreshadows` + `plot_foreshadow_events`；500 条硬上限、逾期按全书跨卷最大章序实时计算含空章与未发布章、章节删除保留标题快照、只有 `abandoned` 可删）、时间线视图（只读聚合章节/节点/关系/伏笔事件，区间支持章节 id 与 position 且 id 优先，未定位最多 200 条）、一致性检查（迁移 `1762800002200-consistency-checks`，`consistency_runs` / `consistency_findings` / `consistency_ignore_stats`；6 条规则全做，请求可传 `rules` 子集分批灰度；忽略必须带原因、计数按作品保留不随 run 清理；run 保留最近 50 次 / 90 天）；前端右栏「伏笔 / 时间线 / 一致性」三页签，一致性入口在工作台「体检」与剧情面板两处共用同一页面，节点检查器加「标记伏笔」；**三开关（`plot.foreshadow` / `plot.timeline` / `plot.consistency`）与 404 门禁未实现**，等产品单独给方案；契约 41 文件 / 442、全量 API 268 文件 / 2569、web 196 文件 / 1527 全绿，lint/build 通过，迁移 72 条；隔离库 2100/2200 up/down/up 通过。
- v2.76（2026-12-17）W25b 剧情 §2.11–§2.13 交付为 [M3c-10 剧情强化P2后半程](./M3c-10-剧情强化P2后半程/README.md)（T01–T09）：锚点后半程（迁移 `1762800001800-plot-anchor-lifecycle`，锚点增失效/校验三列 + `plot_anchor_events`；章节保存后防抖 2 秒校验、节点惰性校验；段落缺失标失效不删除、同 pid 恢复自动 active、手工解除保留记录；重挂/解除/批量四端点，`PLOT_ANCHOR_LIFECYCLE` 默认关）；草稿可追溯（迁移 `1762800001900-chapter-draft-origins`，接受 AI 修订 / 手工保存段级 diff / Markdown 导入三写入点，当前来源与历史链两端点，`PLOT_DRAFT_TRACE` 默认关）；作品备份（迁移 `1762800002000-work-backups`，`.sfwork` 含版本与锚点、逐文件 checksum、10 分钟签名下载、dry-run + 恢复到新作品、保留 3 份 / 30 天，`WORK_BACKUP` 默认关）；前端 `plot.anchorLifecycle` / `plot.draftTrace` / `work.backup` 三开关默认关；契约 38 文件 / 429、全量 API 263 文件 / 2532、web 193 文件 / 1517 全绿，lint/build 通过，迁移 70 条；隔离库 1800/1900/2000 up/down/up 通过。
- v2.75（2026-12-17）M3c-9 复验状态回写：档案 01/02/03 升 v1.1（T01–T09 全部落地；D01–D08 已落地、D09 部分完成）；本轮验证前端全量 1541/1541、契约 412，1,000 章基准聚合 P95 ≈ 50ms、正文检索 ≈ 36ms；后端验收 4 条 P1 已修复待复验；数据库迁移与 e2e 用例待 CI（以 CI 结果为准）；七切片开关默认关闭。v2.73 为实现分支自测基线。
- v2.74（2026-12-17）W19 工作台六项交付为 [M-Ed-7 工作台六项](./M-Ed-7-工作台六项/README.md)（T01–T10；T03/T04 选区联动复用 M-Ed-4）：布局预设（写作/改稿/设定/推演 + 自定义 ≤2，`workbench.layout.v1`，宽度复用既有面板状态）、章节阶段流水线（迁移 `1762800001700-chapter-stage-pipeline` 增 `chapters.stage_updated_at`，发布只能从待定稿、撤销发布只能退回待定稿，非法 409，前进/回退写审计，`CHAPTER_STAGE_PIPELINE` 默认关且关闭态 `/meta` 保持 W21 自由赋值）、会话恢复（按作品隔离、最近 3 个作品、≤64KB、章节删除不提示，只恢复布局与滚动/光标）、底栏节奏（会话字数/专注时长/修订密度/目标进度，本地计算）、Markdown 拖入导入（本地解析预览 + `POST /works/:workId/import/markdown` 单事务，`WORKBENCH_IMPORT` 默认关；知识条目引用块依赖 M-Ed-6 暂不含）、语音输入与降级（Web Speech API）；前端六个 `workbench.*` 开关默认关；契约阶段与导入段（35 文件 / 410）、全量 API 257 文件 / 2508、web 188 文件 / 1500 全绿，lint/build 通过，迁移 67 条；同步本索引 M-Ed-5 状态为已交付、M3c-9 为已完成。
- v2.73（2026-12-17）M3c-9 W21 章节导航 T01–T09 全部交付并收口 B3 编辑体验（W15 多页签已于 2026-12-14 随 M-Ed-5 交付验收；W26 设计待评审）：T01 迁移 `1762800001500-chapter-navigation-meta`（`chapters` 增 `stage` / `word_target` / `last_edited_at` / `search_text` + 两 CHECK + 三条聚合索引，存量回填）与 `1762800001600-chapter-navigation-volume-target`（`volumes` 增 `word_target` + CHECK、`chapters(work_id, position)` 索引），隔离库 up/down/up 通过；契约 `chapter-navigation.ts` 导航聚合 / 搜索 / 批量 / 元信息 / 章节上下文（单测 7）；`ChapterNavigationService`（卷/章 + 修订/待办/评论三条批量计数，无 N+1；1000 章组装 P95 门禁）与 `CHAPTER_NAV_AGGREGATE`；健康度徽标（≤2 + 溢出、点击定位面板/章节）、阶段圆点；左栏三页签（章节/知识库内嵌/只读大纲，三面板保持挂载不丢选区）与 `nav.panels`；标题本地过滤 + `GET /search` 正文命中段落 pid + Ctrl+G 跳章与最近访问 5 条（`CHAPTER_NAV_SEARCH`）；`PATCH /chapters/batch` move_to_volume/rename_sequential/split_volume/merge_chapters 单请求事务、重命名前 5 预览、合并正文拼接与引用迁移/重复 pid 锚点失效、版本快照顺延、反馈区间去重（`CHAPTER_NAV_BATCH`）；目标字数列与卷汇总、章节元信息编辑（`nav.meta`，附加 `PATCH /chapters/:id/meta`）；`GET /chapters/:id/context` 剧情锚点与知识引用账本反查、无锚点降级（`CHAPTER_NAV_LINKAGE`；附加聚合端点，避免给既有 `plot-node-refs` / `knowledge/refs` 加开关影响原功能）；j/k、Enter、Home/End、首字母与拖拽跨卷移动；T09 四开关默认值与独立性单测 5、灰度矩阵 e2e 3、1000 段命中与 1000 章组装性能门禁；契约 34 文件 / 403、全量 API 254 文件 / 2496、web 180 文件 / 1469 全绿，lint/typecheck/build 通过；迁移 66 条。
- v2.72（2026-12-17）W21 章节导航七项立项为 [M3c-9 章节导航](./M3c-9-章节导航/README.md)（接 M3c-8）：新增 01 需求（D01–D09）、02 技术方案（一次迁移、契约一段、3 个新端点 + 2 个复用端点、七切片开关、与多页签/命令面板/编辑器的耦合点）、03 任务规划（T01–T09 共 17 人日）；设计口径未改，本轮只做立项登记，不新增产品代码。
- v2.71（2026-12-17）合并 main 收敛文档：新增 [M3c-8 剧情强化P1P2](./M3c-8-剧情强化P1P2/README.md) 档案目录与索引行（01 需求 D01–D09、02 技术方案三次迁移/契约三段/10 端点、03 任务 T01–T09 共 20.5 人日），状态随分支实际改为「已完成（T01–T09）」；补入正文编辑器详细设计 6 篇与 [M-Ed 正文编辑器优化档案](./M-Ed-正文编辑器优化/README.md)（按「补充参考」归档，非 SSOT 权威，不并入本索引）；接口契约升 v1.3.2、前端规范升 v1.2。
- v2.70（2026-12-17）W17 T08–T09 交付并收口 W17 剧情 P1/P2（T01–T09 全部完成）：T08 迁移 `1762800001400-plot-node-text-anchor-source`（锚点 `source` 两态 + CHECK，存量按 manual，隔离库 up/down/up 通过）；契约节点到正文段（起草请求/上下文/响应、接受请求/响应、锚点 source，单测 +2）；`plot-node-draft.ts` 纯函数（段落集合、段首摘要、显式段落 → 新增首段 → 首段兜底，3 用例）；`PlotNodeDraftService`（scope='chapter' 起草任务带来源节点/前置祖先/归属角色与幂等键，结果只进修订集；接受复用 M-Ed-2 事务并回写 draft 锚点，显式段落缺失只跳过、重复接受幂等，7 用例）；两端点由 `PLOT_NODE_DRAFT` 默认关（关闭 404，e2e 3）；T09 四开关默认值与独立性单测 2、灰度矩阵 e2e 2（全关四端点 404 + 逐个开启仅影响自身）、锚点挑选性能门禁（2000 段 P95 ≤ 5ms）；真实 PostgreSQL + Redis 实测剧情模块 30 文件 / 288 用例、剧情 e2e 全绿，契约 33 文件 / 396、全量 API 243 文件 / 2426、web 174 文件 / 1452 全绿，lint/build 通过；迁移 64 条；W17 状态「已完成」。
- v2.69（2026-12-17）W18 T07 测试、性能与灰度交付并收口 W18（T01–T07 全部完成）：三开关默认值与独立性单测 4 用例；灰度矩阵 e2e 4 用例（全关 / 仅预览 / 仅生命周期 / 仅私有，关闭态端点 404、预览字段不下发、私有条目不进全局列表）；预览计算性能门禁（50 条 preview+flags P95 ≤ 5ms）；`bench/knowledge.bench.ts` 增预览列表场景，实测列表 P95 25.58ms、预览列表 P95 27.08ms（门禁 ≤300ms）、相似度 P95 73.99ms、备份 2000 条 98.09ms 全部 PASS；契约 33 文件 / 395、全量 API 237 文件 / 2408、web 174 文件 / 1452 全绿，lint 通过；迁移 63 条；W18 状态「已完成」。
- v2.68（2026-12-17）W18 T06 作品私有条目与可见性交付：迁移 `1762800001300-knowledge-entry-visibility`（`visibility` / `home_work_id` + CHECK + 两索引，按作品库回填，外键 `ON DELETE SET NULL`，隔离库 up/down/up 通过）；契约可见性枚举、摘要 `visibility`/`home_work_id`、创建入参与切换请求/响应；`KnowledgeEntriesService` 私有创建与 `setVisibility`（标签域重建、被引用 409、缺作品 400、幂等、审计），全局列表/检索/统计/注入/引用按可见性过滤，越权 404（7 用例）；`PUT /knowledge/entries/:id/visibility` 由 `KNOWLEDGE_WORK_PRIVATE` 默认关（关闭 404，e2e 3/3）；知识库回归 116 用例全绿；W18 保持「实施中」，剩余 T07。
- v2.67（2026-12-17）W18 T03 旧 `structured` 分批迁移与 dry-run 交付：契约迁移请求/响应（4 类、`limit` ≤200、按类型统计与样例、`dry_run` 默认 true）；`structured-migration.ts` 纯函数（旧字符串段落 / `sections` / paper 别名 / 字符串角色情节线 / 旧 `completion` → 新结构 + 契约校验，9 用例）；`KnowledgeStructuredMigrationService`（按类型分批、写回新结构与 `search_text`、失败标 failed 且保留旧结构与原文，6 用例）；`POST /knowledge/maintenance/migrate-structured` 由 `KNOWLEDGE_MERGE_SUGGESTIONS` 默认关（关闭 404，e2e 7/7）；无新增迁移；W18 保持「实施中」，剩余 T06–T07。
- v2.66（2026-12-17）W18 T02 合并/撤销/失效引用清理交付：迁移 `1762800001200-knowledge-merge-snapshots`（快照表 + `suggestion_id` 唯一索引 + 撤销部分索引），隔离库 up/down/up 通过；契约 accept/ignore/undo/cleanup-refs 段与 `KNOWLEDGE_MERGE_UNDO_DAYS`；`KnowledgeMergeActionsService`（同库校验、标签/引用/关联迁移、来源软删、30 天快照撤销、只回退本次迁移行、失效引用清理 dry_run 默认 true，10 用例）；四端点由 `KNOWLEDGE_MERGE_SUGGESTIONS` 默认关（关闭 404），e2e 6/6；全量 API 230 文件 / 2373 用例、契约 33 文件 / 395、web 174 文件 / 1452 全绿；W18 保持「实施中」，剩余 T03、T06–T07。
- v2.65（2026-12-17）W18 T01 条目生命周期（合并建议表与相似度任务）交付：迁移 `1762800001000-knowledge-merge-suggestions`（`knowledge_merge_suggestions` 表、四态/两端不同/score 三约束、pending 部分唯一索引、30 天过期）与 `1762800001100-knowledge-merge-job-kind`（`knowledge_jobs.kind` 扩 `merge_scan`），隔离库 up/down/up 通过；契约合并建议段（状态枚举、建议/列表/扫描请求响应，单测 +3）；`merge-similarity.ts` 标题归一 + 摘要二元组 Dice ≥0.85、仅同类型、较早为 target（9 用例）；`KnowledgeMergeSuggestionsService`（扫描落库、dry_run、幂等、过期转 expired、默认只列 pending、作者隔离，8 用例）；worker `merge_scan` 分发（1 用例）；两端点由 `KNOWLEDGE_MERGE_SUGGESTIONS` 默认关（关闭 404），e2e 3；契约 33 文件 / 395、全量 API 229 文件 / 2360、web 174 文件 / 1452 全绿；W18 保持「实施中」，剩余 T02–T03、T06–T07。

### 2026-12-16

- v2.64（2026-12-16）W18 知识库 P1/P2 首切片 T04–T05（列表可扫读）交付：契约 `knowledge.ts` 增 `preview` / `flags` 可选字段、四值状态簇枚举与预览上限常量（`KNOWLEDGE_PREVIEW_LINE_MAX` / `LINE_LENGTH_MAX` / `KNOWLEDGE_STALE_DAYS`，单测 +4）；`knowledge-preview.ts` 11 类预览行（摘要 / 研究问题 / 角色情节计数 / 设定项 / 技法场景 / 时间跨度等）与状态簇纯函数（`has_refs` / `stale` / `needs_review` / `private`，17 用例）；列表与详情接入并新增 `KNOWLEDGE_PREVIEW` 默认关（关闭时不输出新字段、旧行为不变，e2e 5/5）；前端三档密度（`kb.list.density` 本机记忆，切换不重新请求列表）、服务端预览与状态簇渲染、字段缺失降级标题 + 摘要、详情预览块（`knowledge.preview` 默认关）；真实 PostgreSQL 17 + pgvector 0.8.0 与 Redis 8 实测预览纯函数 17/17、e2e 5/5，契约 392、全量 API 226 文件 / 2339 用例、web 174 文件 / 1450 用例全绿；W18 状态改「实施中」，剩余 T01–T03 条目生命周期与 T06–T07 私有条目与灰度。
- v2.63（2026-12-16）W17 剧情 P1/P2 T06–T07（树的可观测性）交付：迁移 `1762800000900-plot-node-status`（`plot_nodes` 加 `derived_status` / `manual_status` / `status_source` + 三 CHECK，按锚点回填存量，隔离库 up/down/up 实测）、契约 `plot.ts` 可观测性段（四态 / 体检问题与汇总 / PATCH 状态请求响应 / 节点只读状态字段，单测 +3）、`plot-node-status.ts` 推导纯函数（4 用例）与 `plot-health.ts` 四条体检纯规则（6 用例）、`PlotHealthService`（只读体检、500 节点缓存 5 分钟 + refresh、手改审计、锚点变更只重算 derived，9 用例）、两端点与 `PLOT_NODE_HEALTH` 默认关（e2e 4）、前端状态徽标 + 检查器手改 + 「体检」面板（跳转/忽略/关闭，`plot.health` 默认关）；真实 PostgreSQL + Redis 实测剧情模块 25 文件 / 272 用例、剧情 e2e 32 用例全绿，全量 API 224 文件 / 2317 用例与 web 173 文件 / 1438 用例全绿；W17 状态保持「实施中」，剩余 T08–T09（节点到正文、测试灰度）。
- v2.62（2026-12-16）W17 剧情 P1/P2 T04–T05（增量建树与差异合并）交付：迁移 `1762800000800-plot-generation-diff`（`plot_generation_drafts` 加 `source_range` / `diff_json` / `merge_key` / `merge_result` + 作品时间索引，up/down/up 实测）、契约 `plot.ts` 增量建树段（章节区间请求、三类差异项与匹配依据、合并请求/响应，单测 +4）、`plot-diff.ts` 匹配纯函数（标题 → 来源章节 → 相似度 ≥0.75，待删只取区间锚点，单测 8）、`PlotDiffService`（区间解析复用 `plot_generate` 草稿链路、差异按需计算落库、默认只追加、逐条修改/删除与手工改挂、合并前存版、失败整体回滚、重复提交幂等、非叶子删除 409）、`PlotDiffController` 三端点与 `PLOT_DIFF_MERGE` 默认关（关闭态 404）；真实 PostgreSQL + Redis 实测服务 7/7、e2e 5/5、受影响剧情/处理器 70/70；W17 状态保持「实施中」，剩余 T06–T09（可观测性、节点到正文、测试灰度）。
- v2.61（2026-12-16）W17 剧情 P1/P2 首切片 T01–T03（分叉推衍）交付：迁移 `1762800000700-plot-derive-forks`（`plot_derive_forks` + 每步序号唯一索引 + 会话/步骤级联 + 任务与采纳节点弱引用）、契约 `plot.ts` 分叉段（创建 2–3 条、采纳主树/分支、比较与采纳响应，单测 3）、`PlotForkService`（只在暂停点分叉、每步 ≤3 与会话 ≤12 超限 409、续推单条、失败回落 draft 且不影响其他分叉、采纳复用节点写入口并推进版本存版、丢弃只读）、`PlotForkController` 五端点与 `PLOT_DERIVE_FORK` 默认关（关闭态 404）；真实 PostgreSQL 17 + pgvector 0.8.0 与 Redis 8 实测 fork 服务 10/10、fork e2e 5/5、受影响剧情与处理器 32/32、契约 381 全绿；W17 状态改「实施中」，剩余 T04–T09（增量建树、可观测性、节点到正文、测试灰度）。
- v2.60（2026-12-16）W28 功能常量与设置面板 T05–T08 完成并收口：`/settings` 设置页（基础 7 项可编辑保存、高级 26 项二次确认后只读、锁定 32 项展示原因/来源、搜索、单项恢复默认、未保存离开提示、`?key=` 深链高亮、四档视口与键盘可达）、`FeatureSettingsProvider` 启动加载一次并把基础 7 项接入自动保存 / 知识每页 / 侧栏默认展开 / 减弱动效 / 搜索防抖 / 抽屉宽度 / Toast、`open_settings` 迁移到 `/settings?key=`（未知键回落首页，面板关闭时 `/admin` 原样保留）；GateG4–G5 通过，回归实测 web 171 文件 / 1420 用例、settings e2e 2 条、契约 378、全量 API 214 文件 / 2256 与迁移门禁通过（详见任务规划 v0.3 §十一）。
- v2.59（2026-12-16）W28 功能常量与设置面板 T01–T04 实施（后端关键路径）：契约 `feature-settings.ts`（65 项唯一注册表 / 7 基础 + 26 高级 + 32 锁定 / 6 契约锁定项 / 不变量校验 / 设置 API 契约，单测 19）、迁移 `1762800000600-feature-settings`（`site_config.feature_settings jsonb` + 对象 CHECK，隔离库 6 用例）、`FeatureSettingsService`（合并 / `hard_max` 钳制 / 60 秒缓存 / 列级写入 / 逐键审计，单测 25）、三端点与 `FEATURE_SETTINGS_PANEL` 默认关（e2e 8）；`SiteConfigService.updateConfig` 改列级 UPDATE 避免覆盖新列；纠正过期口径：M-Rec-1（智能推荐）已于 2026-12-14 交付（T01–T08），非「未编码」。
- v2.58（2026-12-16）M3c-6 剧情增强二期 L6 收口 T25 完成：沙箱内 PostgreSQL 17 + pgvector 0.8.0 与 Redis 8 实测全量 API 210 文件 / 2217 用例全绿、55 条迁移空库 up → 全量 down → 再 up 双跑通过、六条主路径 API e2e（钩子/信息差/因果/弧光/模板/反馈）通过、Playwright 浏览器回归 34 条全绿、`lint`/`typecheck`/`build` 全绿；回归修复测试库 DROP 漏 `character_arcs`/`character_arc_stages`、因果连线被线性环校验拦截、节拍模板校验状态码改回 400 及 5 处过期夹具/断言；D19–D20 满足，B2a 收口，M3c-6 状态改为「已收口」。
- v2.57（2026-12-16）M3c-6 剧情增强二期 L5 读者反馈 T21–T24 完成：迁移 `1762800000500-reader-feedback-links`（`reader_feedback_links` 表、4 FK、3 CHECK、`COALESCE` 唯一索引、结束章删除触发器置 truncated）、契约 `reader-feedback-link.ts`（5 信号 / 区间 / 汇总与 R-01–R-03 洞察 / 500 条与 200 章上限）、`reader-feedback-summary.ts`（区间展开 / 最新覆盖 / 情绪样本量加权）、`ReaderFeedbackService` 与五端点（`PLOT_READER_FEEDBACK` 默认关）、前端作品级「反馈」视图 + 编辑器「本章反馈」侧栏 + 锚点章节反馈反查与 `reader.feedback` 开关；契约 12、汇总纯函数 15、web 全量 1387 通过，API e2e 与迁移测试待 CI；分册 03 与 README 同步实施状态，L5 改为「T21–T24 已交付」。
- v2.56（2026-12-16）M3c-6 剧情增强二期 L4 节拍表 T18–T20 完成：迁移 `1762800000400-plot-template-apply`（`plot_generation_drafts.source` / `plot_nodes.origin` 扩 template，down 拒绝未清理存量）、契约（模板草稿 payload / 预览请求 / 提交响应 / 节点模板来源属性）、`plot-template-preview.ts`（排序去重 / 范围过滤 / 截断）、`PlotTemplateService`（预览、提交、丢弃、7 天过期、行锁幂等、旧 `/generations` 隔离）、四端点与 `PLOT_TEMPLATE_APPLY` 开关、前端剧情侧栏「模板」入口与预览对话框；契约 347、预览纯函数 9、web 模板面板 7 通过，API e2e 与迁移测试待 CI；分册 03 与 README 同步实施状态，L4 改为「T18–T20 已交付」。
- v2.55（2026-12-16）M3c-6 剧情增强二期 L3 角色弧光 T14–T17 完成：迁移 `1762800000300-character-arcs`（`character_arcs` / `character_arc_stages` + `character_growth_events.arc_stage_id`，可延迟唯一约束）、契约 `character-arc.ts`（弧光 / 阶段 / 体检 / 节点反查）与成长事件绑定、`character-arc-checkup.ts`（A-01–A-05）、七端点与 `CHARACTER_ARC` 开关、角色面板「弧光」看板 / 成长事件阶段下拉 / 节点「角色推进」反查、角色包导入导出保留弧光；契约 336、弧光纯函数 12、web 弧光看板 6 通过，API e2e 与迁移测试待 CI；分册 03 与 README 同步实施状态，L3 改为「T14–T17 已交付」。
- v2.54（2026-12-16）M3c-6 剧情增强二期 L2 因果链 T10–T13 完成：迁移 `1762800000200-plot-link-causal`（`plot_links.causal_type` + CHECK + 部分索引）、契约（因果类型 / 节点因果角色 / 连线 PATCH / 全分支体检 / 导入导出 v3）、`plot-causal-checkup.ts`（C-01–C-05、分支隔离、锚点优先与 `inferred`）、`PATCH links/:linkId` + `GET causal-checkup` 端点与 `PLOT_CAUSAL` 开关、前端因果检查器 / 只看因果 / 「因果」体检面板；契约 320、web 1354、因果纯函数 11 通过，API e2e 待 CI；分册 03 与 README 同步实施状态，L2 改为「T10–T13 已交付」。
- v2.53（2026-12-16）M3c-6 剧情增强二期 L1 读者信息差 T07 完成：`plot-facts.controller.ts`（11 端点，静态段 overview/matrix/checkup 先于 `:factId`）+ 服务层补 9 方法（事实 CRUD + 事件追加/列表/删除 + overview，注入 `@Optional() AuditService`）+ 契约补 `plotFactOverviewListSchema` + `PLOT_INFO_GAP` 开关；单测 36/36 + API 集成测试 15/15（真实 PostgreSQL，覆盖 I-01/I-06/I-08/I-13），typecheck/lint/build 全绿；分册 03 与 README 同步实施状态，L1 改为「T05–T07 已交付」。
- v2.46（2026-12-16）M5 发布质量门禁 T01–T10 交付：性能采样（接口 P95 175.06ms / P99 190.82ms、SSE 6.43ms、50 并发 0 错误、队列上限 8、编辑器三档、千章首屏 28.08ms）、章节树窗口化、8 页面 axe 0 serious-critical、安全复查（critical 0，zod high 例外）、备份恢复 RTO 2.69s、应用回滚 3.58s；新增 6 份验收报告与《M5 发布回滚手册》；状态改「已交付」，Edge/Safari 与 WAL RPO 待 CI/预发。

### 2026-12-15

- v2.52（2026-12-15）M3c-6 剧情增强二期 L0 章末钩子 T03 完成：钩子前端三入口（章节树徽标 + 编辑器「本章钩子」面板 + 作品级「钩子」视图）+ 6 方法 client 封装（`plot-hooks-client.ts` / `plot-hooks-shared.tsx` / `plot-chapter-hooks.tsx` / `plot-hooks-panel.tsx`），单测 26/26、受影响既有前端测试 35/35 无回归、typecheck/lint/build 全绿；保存只写 chapter_hooks 不触发章节版本；分册 03 与 README 同步实施状态，L0 改为「T01–T03 已交付」。

### 2026-12-12

- v2.51（2026-12-12）M3c-7 子图注入 T01–T10 全部交付：契约 `subgraph.ts`、数据源快照（6 次批量查询无 N+1）、四类种子、P0/P1 1 跳扩展打分、标签 boost 50、maxNodes 8 / maxEdges 12 与 7 步降级渲染、预览接口 `POST /works/:workId/subgraph/preview`、任务接入 `input_summary.subgraph` + `progress{subgraph_built}`；性能 100 角色 / 150 关系 `build` P95 < 150ms，里程碑回归 76 文件 / 801 用例全绿；新增分册 [04-实施记录](./M3c-7-子图注入/04-实施记录.md)、[05-验证结论](./M3c-7-子图注入/05-验证结论.md)，状态改「✅ 已交付（T01–T10）」，开关 `AI_SUBGRAPH_INJECTION` 默认关闭。

### 2026-12-08

- v2.50（2026-12-08）M3c-5 T14 集成回归闭环 KNOWN-01、T15 D19 P95 基线对比完成（代码基线 `764a956` vs HEAD，列表 96.5% 零回归 / 详情双口径 PASS / 预检 6.74ms，[性能基线报告](./M3c-5-知识库增强/性能基线报告.md)）；M3c-5 状态改为「✅ 已交付（T01–T15）」，同步功能清单、发布登记与状态变更表。

### 2026-12-05

- v2.49（2026-12-05）M3c-5 T07 建议服务与端点完成：`POST /entries/:entryId/tags/suggest` 与 `.../suggestions/decide`（开关关闭 503）；限流同一作者每分钟 10 次 → 429；展示 0.6 / 预填 0.8 双阈值；`apply_prefill` 只追加 ≥0.8 受控词并刷 `search_text`；decide 同一 `(id, action)` 幂等、反向 409；worker 接入 provider、入库成功后投递 `tag_suggest` 作业；新增 8 条单测；状态改为「实施中（T01–T07、T09、T11 完成）」。
- v2.48（2026-12-05）M3c-5 T06 建议 provider 完成：`apps/api/src/knowledge/tag-suggestion/` 移植词典 / 类型 / 解析真源（02 §1.3），规则层长词优先（基础置信度 0.85 + `TYPE_CATEGORY_PRIORS`）、LLM 层 8 秒超时 fail-open（`llm_dropped=true`）、合并 ≤8 建议 / ≤3 新候选；装配端口 `KNOWLEDGE_TAG_SUGGESTION_PROVIDER` 注册进 knowledge 模块，提示词仍从 docs 真源导入；新增 12 条单测（含超时注入）；状态改为「实施中（T01–T06、T09、T11 完成）」。
- v2.47（2026-12-05）M-Ed-3/4 清除误述的任务编号：此前把「浏览器 E2E 验收」误标为不存在的 T10（收口决策亦被表述为 T09 部署），该分册任务表只有 T01–T08；4 份分册与总索引统一改为描述性表述，分册 README 升 v1.6。
- v2.46（2026-12-05）M-Ed-3/4 浏览器 E2E 验收通过：HEAD `0195e39` 复跑 `pnpm exec playwright test med4` 4 passed（1.3m，D10 联动不抢焦点 / D11 默认键位与改键生效 / D12 关闭开关不渲染联动卡片）；范围澄清——任务规划正式任务表仅 T01–T08，未定义部署任务，经确认本期收口无需部署；分册 README 升 v1.5。
- v2.45（2026-12-05）M-Ed-3/4 T07 全量回归通过：`pnpm run ci` exit 0（vitest 全量 300 文件 / 2844 用例 + api real PostgreSQL/Redis + web build 全绿），G4 门禁全部满足；T08 文档收口：04/05 升 v1.2、分册 README 升 v1.4，状态改「已交付（T01–T08 全部完成）」。
- v2.44（2026-12-05）M-Ed-3/4 T06 设置页 UI 接线：`ShortcutsSettingsModal`（改键界面）+ 10 单测，`editor-status-bar`「键位」按钮，`editor-pane` 接线；`src/editor` 55 文件 / 496 用例全绿；04/05 分册升 v1.1，状态改「实施中（T01–T06 全部完成含设置页 UI，T07/T08 待做）」。

### 2026-12-04

- v2.43（2026-12-04）M-Ed-3/4 进入实施：T04–T06 完成（联动事件/左右栏订阅、快捷键注册表/冲突检测、键位设置/恢复默认），修复联动插件状态跨实例共享 BUG，med4 E2E 4 用例全绿，`pnpm run ci` 全绿（commit 6ace4e2）；状态改为「实施中（T01–T06 核心完成）」；新增 04 实施记录与 05 验证结论（D10/D11/D12 逐条有证据）。
- v2.42（2026-12-04）M-Ed-3 T10 文档收口：新增 05 验证结论（TC-ED3-01~09 逐条证据、性能实测 p50 92ms / FPS 59.9、3 条 ⚠️ 单测覆盖），状态改为「已交付（T01–T10 完成）」；回写设计稿 §八 开放问题实施结论。

### 2026-12-03

- v2.41（2026-12-03）M3c-5 T11 引用计数完成（摘要 `ref_work_count`、单次聚合、无 N+1），状态改为「实施中（T01–T05、T09、T11 完成）」。
- v2.40（2026-12-03）M3c-5 T09 注入契约与渲染完成（8 条 / 4000 字预算、超限降级、跨作者 404），状态改为「实施中（T01–T05、T09 完成）」。
- v2.39（2026-12-03）M3c-5 T05 建议表与作业完成（`knowledge_entry_tag_suggestions`、`tag_suggest` 入队/查询），状态改为「实施中（T01–T05 完成）」。
- v2.38（2026-12-03）M3c-5 T04 标签契约与端点完成（POST/PATCH/merge，旧端点不变），状态改为「实施中（T01–T04 完成）」。
- v2.37（2026-12-03）M3c-5 T03 标签分域服务完成（分域/分类/合并/禁用/搜索/计数），状态改为「实施中（T01–T03 完成）」。
- v2.36（2026-12-03）M3c-5 知识库增强进入实施：T01 迁移 dry-run、T02 标签表重建完成（迁移 1762100000000，双跑验证全 PASS），状态改为「实施中（T01–T02 完成）」。
- v2.35（2026-12-03）合并远端 main 与本地 M3c-4 T11–T17：M3c-4 状态回到「已交付（T01~T17，D1–D26 通过）」，分册编号定为 04 评审 / 05 复审 / 06 实施 / 07 验证结论；保留本地 M-Ed-3 装饰层视口化档案（T01 完成）与远端 M-Ed-3/4 档案。
- v2.34（2026-12-03）补 M5 02 技术方案与 03 任务规划：T01–T10、G0–G5、40 人日，登记 W9；M5 状态改为「01/02/03 已出，待评审」。
- v2.33（2026-12-03）新增 [M5 发布加固](./M5-发布加固/README.md) 档案：01 范围与验收定义浏览器矩阵、性能门槛、备份恢复目标与回滚验收口径，12 条 M5 验收；02/03 待建。
- v2.32（2026-12-03）回写 M3c-3 F4' 状态：由「待编码」改为「已完成 R01~R16」，与 08-验证结论一致。
- v2.31（2026-12-03）合并远端 main（M3c-4 T01–T10）：M3c-4 状态改为“编码进行中（T01–T10 已完成）”，补 06-实施记录；T11–T17 待做。

### 2026-12-02

- v2.30（2026-12-02）M-Ed-6 修订并复审通过（待维护人确认）：`excerpt` 改为保存摘录不写正文、读模型截断、P0 无服务端缓存、评论 stale/多段、删除 `citation_count` 契约；T09/T10 拆分，合计 18.5 人日。
- v2.29（2026-12-02）M-Ed-6 初次评审不通过：2 P0（`excerpt` 语义与正文零写入冲突、评论读模型整段前后文）、5 P1、4 P2；待修订后复审，16.5 人日暂不变。
- v2.28（2026-12-02）新增 [M-Ed-6 正文批注与知识引用](./M-Ed-6-正文批注与知识引用/README.md)：P0 统一读取/边注 + P1 知识引用/默认自动收录；T01–T09，约 16.5 人日，待评审未编码。
- v2.27（2026-12-02）M3c-7 按源流程对齐：默认 E 只扩 P0/P1 硬关系 1 跳、2 跳门禁；boost 50、maxNodes 8 / maxEdges 12、三块模板；图谱主数据 RA-0 后 `characters + character_relations`，知识库字段回退；16.5 人日不变。
- v2.26（2026-12-02）M-Rec-1 按详细设计重写：80 池 / 最多 8 / 默认 5、六项权重、事件式反馈、八态面板；GenerationExtras 快照进 `input_summary.knowledgePack`；14 人日不变。
- v2.25（2026-12-02）工作台切片评审：M-Ed-1/M-Ed-4 去掉「命令面板已存在」依赖，改为待重建；M-Ed-5 统一不做拖拽排序、`sessionStorage['editor.tabs']`，补 D09/D10。
- v2.24（2026-12-02）按 [M-Ed-3 原文](../01-产品与设计/编辑器-卷ED4-M-Ed-3与4.md#part-ed4-deco) 修正 M-Ed-3/4 档案：L0 全量 / L1 轻降级 / L2 重降级 / L3 性能模式，20,000 字/500 锚点、widget ≤300、DOM ≤500、build ≤4ms，验收 D01–D12；13.5 人日不变。
- v2.23（2026-12-02）评审修正：T18 `selection_text` 收口、RA-1 注册补齐、M3c-7/M-Rec-1/M-Ed-5/M-Ed-3/4 人日与车道口径修正；F12 历史稿口径保持。
- v2.22（2026-12-02）文档盘点整改第二批：新增 M3c-7 子图注入、M-Rec-1 智能推荐、M-Ed-5 多页签编辑、M-Ed-3/4 编辑器性能与联动四个档案；F12 标历史稿；同步 §四 口径。
- v2.21（2026-12-02）按文档盘点 v1.1 收口评审：M3c-4/M-Ed-1/2/M3c-6 维护人确认，知识库双域标签确认，RA-0/RA-1 与 ADR-0004 补评审记录；同步 M3c-5/M3c-6 状态与本索引 §四 口径。
- v2.20（2026-12-02）合并远端 main（b9ec11e，29 个提交）：M-Ed-1/2 T01–T31 实现与 04/05 分册、接口契约 editor 分组；保留 06/07 评审记录，档案状态改“已实现，待验收”。
- v2.19（2026-12-02）M-Ed-1/2 补 T01/T18 代码小项。
- v2.18（2026-12-02）M-Ed-1/2 补 05 复审记录：P0/P1 闭环，结论通过（待维护人确认）；01/02/03 升 v1.1、契约升 v1.2，全量 36 / 剩余 24 人日。
- v2.17（2026-12-02）M-Ed-1/2 补 04 评审记录：结论不通过；P0 状态与代码不符、scope 枚举漏值、AI 组可见性与 DoD 冲突；档案状态改为“部分已实现，待修订”。
- v2.16（2026-12-02）M3c-4 补 04 初次评审（不通过，4 P0）与 05 复审（通过，待维护人确认）；01/02/03 修订至 v1.3/v1.1/v1.1，回滚改差量对账、迁移改 176180、关键路径 17.5 人日。

### 2026-12-01

- v2.15（2026-12-01）M3c-6 F 设计修订后复审通过（待维护人确认），六份设计评审全部闭环，估时调整为 66 人日（W12a 35.5 / W12b 30.5）。
- v2.14（2026-12-01）M3c-6 补 09 设计评审 F：读者反馈有条件通过（F-01–F-07），修订后复审。
- v2.13（2026-12-01）M3c-6 E 设计修订后复审通过（待维护人确认），估时调整为 65 人日（W12a 35.5 / W12b 29.5）。
- v2.12（2026-12-01）M3c-6 补 08 设计评审 E：节拍表落树有条件通过（E-01–E-07），修订后复审。
- v2.11（2026-12-01）M3c-6 C/D 设计修订后复审通过（待维护人确认），估时调整为 64 人日（W12a 35.5 / W12b 28.5）。
- v2.10（2026-12-01）M3c-6 补 07 设计评审 D：角色弧光有条件通过（D-01–D-07），修订后复审。
- v2.9（2026-12-01）M3c-6 补 06 设计评审 C：因果链体检有条件通过（C-01–C-06），修订后复审。
- v2.8（2026-12-01）M3c-6 A/B 设计修订后复审通过（待维护人确认），估时调整为 61.5 人日（W12a 34.5 / W12b 27）。
- v2.7（2026-12-01）M3c-6 补 05 设计评审 A-B：章末钩子与读者信息差两份设计有条件通过（A-01–A-05、B-01–B-06），修订后复审；C–F 待评审。
- v2.6（2026-12-01）M3c-6 补 04 评审记录：§七 8 项决策有条件通过，六份专项设计评审为硬前置，排期拆为 W12a（P1 约 32.5 人日）与 W12b（P2 约 27 人日）。
- v2.5（2026-12-01）新增 M3c-6 剧情增强二期档案（合并 2.14–2.19 六项设计：D1–D20、35 个端点、T01–T25、约 59.5 人日），登记为 W12/批次 J
- v2.4（2026-12-01）M3c-5 评审闭环：确认双域标签（作者域 + 作品域），决策 1/3 复审通过，标签迁移与任务估时同步调整为 30.5 人日
- v2.3（2026-12-01）M3c-5 补 04 评审记录：§七 8 项决策有条件通过，决策 1「标签作者级单表」判定需修改为双域标签，复审通过前不启动迁移
- v2.2（2026-12-01）新增 M3c-5 知识库增强档案（01 需求 D1–D20、02 技术方案、03 任务 T01–T14，约 28 人日，待评审未编码），登记为 W11/批次 I

### 2026-11-30

- v2.1（2026-11-30）M3c-4 03 任务规划定稿
- v2.0（2026-11-30）M3c-4 02 技术方案定稿，01 同步升 v1.2 澄清分支视图
- v1.9（2026-11-30）M3c-4 01 升 v1.1：§九 七项范围决策确认，DoD 扩至 D1–D26

### 2026-11-29

- v1.8（2026-11-29）新增 M3c-4 剧情增强档案
- v1.7（2026-11-29）M3c-1 分册列补「补充细则」
- v1.6（2026-11-29）合并仓库 docs：新增 M4 迁移切换档案，M3c-3 补入 04/05/06/07 分册并同步为已交付
- v1.5（2026-11-29）新增 M-Ed-1/2 档案。
> 适用范围：`04-功能交付档案/` 全部功能子目录
> 维护：04-功能交付档案｜关联：[文档中心](../README.md)、[文档编写规范](../08-工作流规范/文档编写规范.md)

---

## 二、发布登记（原文）

> 本节采用**单一口径**：下表只写「当前状态 + 证据落点」，以 main `664ce04`（2026-12-20）实查为准，并与 [未完成功能盘点 v1.13](../03-规划与路线/未完成功能盘点-2026-12-18.md)、[总体实施路线图](../03-规划与路线/架构设计到上线-总体实施路线图.md) 保持同口径。**历史交付事件不改写、不删除**，逐条保留在本节末尾的「发布登记」流水表中；交付细节与验收结论仍以各档案分册与 `docs/05-测试与验收报告` 为准。

| 档案 | 当前状态（2026-12-20） | 证据 / 备注 |
| --- | --- | --- |
| F1 资源拉取与批量导入 | 已交付（新栈） | `apps/api/src/collab/coze-import.controller.ts`；契约 `coze-import.ts` |
| F2 作品管理与访问码 | 已交付（新栈） | `apps/api/src/writing/work.controller.ts`；作品/访问码 schema 在 `packages/contracts/src/writing.ts`（**非** 旧 `works.ts`） |
| F3 在线体验 | 已交付（新栈） | `apps/api/src/writing/experience.controller.ts`、`contracts/experience.ts` |
| F4 站点设置 | 已交付（新栈） | `apps/api/src/site-config/site-config.controller.ts`、迁移 `1761000000000-site-config.ts`（旧 Flask 路径已退场） |
| F5 知识库管理 | 已交付 | `apps/api/src/knowledge/entries.controller.ts` 等 20 个 controller；D01–D30 与 F4' 见 M3c-3 |
| F6 剧情推衍聊天室 | 已交付 | `apps/api/src/chat-room/*` 新栈 + 真实 Provider（PR #46 + #48）+ 前端入口；旧 `story_engine.py` 为历史稿 |
| F7 剧情树 | 已交付 | `apps/api/src/plot/plot.controller.ts` 等；`apps/web/src/plot/*` |
| F8 角色版图 | 已交付（L0–L5） | `character-map.*`；AI 建图真实 Provider（PR #49 配套 #50–#52） |
| F9 角色头像与连线配色 | 已交付 | `character-avatar.service.ts`、`character-relation.service.ts`（`RELATION_COLOR_PALETTE`）、迁移 `1762800002500` |
| F10 智能体管理 | 已交付（新栈） | `apps/api/src/agent/agent.controller.ts`（`ai-agents` / `ai-tools`）、`agent-provision.controller.ts`（`ai-projects/.../bind-roles`、`ai-roles/:roleId/progress`）；**旧 `modules/agent_management/*.py` 与 `POST /api/agents/migrations/role-bindings` 已不存在** |
| F11 多平台 Agent 协同 | 已交付 | `collab/channel/flowise.channel.ts`、`collab/retrieval/fastgpt.client.ts`、`collab-archive.service.ts`（n8n） |
| F12 工作流管理 | 冻结（历史稿） | 旧 Flask 模块随 M4 退场；新链路为 `apps/api/src/workflow/workflow.controller.ts`（M4-T10） |
| M2 变更协作 | 已交付 | `apps/api/src/revision/*`；`tests/e2e/m2-collaboration.spec.ts`；04 实施记录见待补项 |
| M3a AI 创作基座 | 已交付 | `ai/ai-task.{queue,processor,sse}.ts`；`tests/e2e/m3a-ai-creation.spec.ts` |
| M3b Agent 与工具 | 已交付 | `contracts/agent-config.ts`、`agent.controller.ts`；`ai_tools` 15 条种子 |
| M3c-1 剧情 | 已交付（一、二阶段） | `plot.controller.ts`、`plot-branch/version.controller.ts`；节点↔正文关联由 M3c-8 T08 交付（`1762800001400`、`plot-anchor.controller.ts`） |
| M3c-2 角色版图 | 已交付（L5 验收通过） | character 系列 controller、`05-验证结论.md` |
| M3c-3 知识库 | 已交付 | `knowledge/` 20 个 controller、迁移 `1762100000000` 起；D19 真实模型门禁沿用 M3b 口径（见 05） |
| M3c-4 剧情增强 | 已交付（T01–T17） | `plot-branch/version/anchor.controller.ts`、迁移 `1761800000000` |
| M3c-5 知识库增强 | 已交付（T01–T15） | `knowledge/tags.controller.ts`、`tag-suggestion/*`、`bench:refs` |
| M3c-6 剧情增强二期 | 已交付（T01–T25） | 六车道 controller + 迁移 `1762800000000`–`1762800000500`，六开关默认关 |
| M3c-7 子图注入 | 已交付（T01–T10） | `contracts/subgraph.ts`、`character/subgraph/subgraph.controller.ts`、`AI_SUBGRAPH_INJECTION` 默认关 |
| M3c-8 剧情强化 P1/P2 | 已交付（T01–T09） | `plot-fork/diff/health/node-draft.controller.ts`，四开关默认关 |
| M3c-9 章节导航 | 已交付 | `chapter-navigation.controller.ts`、迁移 `1762800001500/1600`、`test/chapter-navigation.e2e-spec.ts`、7 前端开关；DB/e2e 已在库 |
| M3c-10 剧情强化 P2 后半程 | 已交付（T01–T09） | `plot-anchor-lifecycle`、`draft-origin`、`work-backup`、迁移 `1800/1900/2000` |
| M3c-11 剧情强化 P1 前半程 | 已交付（T01–T08） | `foreshadow.controller.ts`、`timeline.controller.ts`、`consistency.controller.ts`（含 2026-12-20 新增 `consistency/ignores` 三端点） |
| M3c-12 命令面板 | 已交付（T01–T07） | `workbench/commands/*`、`palette.enabled` 默认关 |
| M3c-13 右侧面板强化 | 已交付 | `workbench/panel-model.ts`、`generation-strip.tsx`、负反馈迁移 `1762800002300` |
| M3c-14 选区菜单 P1/P2 | 已交付 | `contracts/selection.ts`、`selection/*`、`commands/granularity.ts` |
| M4 迁移切换 | 已交付（T1–T15） | 唯一写入方切换至 NestJS/PG，旧 Flask 与 JSON 退场；验收见 `docs/05` |
| M5 发布加固 | 已交付（T01–T10） | 6 份验收报告、`chapter-tree-virtual.ts`、`m5-*.spec.ts`；真机项转 M6 D 组 |
| M6 上线发布 | 物料备齐，真机/预发待执行 | Dockerfile ×2、`infra/docker-compose.release.yml`、`infra/nginx/storyforge.conf`；未完成项见盘点 D-1~D-11 |
| M-Ed-1/2 选区菜单与 AI 内联 | 已验收（带条件，2026-12-20） | `contracts/editor-ai.ts`、`selection-task.controller.ts`、迁移 `1761900000000`、`tests/e2e/med1-/med2-` |
| M-Ed-3 装饰层视口化 | 已交付（T01–T10） | `editor/decorations/*`、`tests/e2e/med3-decorations.spec.ts` |
| M-Ed-3/4 编辑器性能与联动 | 已交付 | `editor/shortcuts/*`、`editor/linkage/*`、`tests/e2e/med4-linkage-shortcuts.spec.ts` |
| M-Ed-5 多页签编辑 | 已交付（T01–T10） | `editor/editor-tabs.ts`、`use-editor-tabs.ts`、`tests/e2e/m1-multitab.spec.ts` |
| M-Ed-6 正文批注与知识引用 | 已验收（2026-12-20，CI 全绿） | `annotation/*`、迁移 `1762800002400`、`tests/e2e/med6-annotations.spec.ts` |
| M-Ed-7 工作台六项 | 已交付（T01–T10） | `workbench/{layout-presets,session-restore,markdown-import,use-speech-input}.ts`、`chapter-stage.service.ts` |
| M-Ed-正文编辑器优化（母档案） | W0 由兄弟档案交付；**W1–W4 已交付（2026-12-20 复核）** | 11 个开关已注册并消费：`editor/find/find-bar.tsx`、`editor/paste/paste-sanitize.ts`、`workbench/chapter-outline-panel.tsx`、`editor/undo/undo-bar.tsx`；`feature-flags.ts` 的 `editor.*` |
| M-Rec-1 智能推荐 | 已交付（T01–T08） | `knowledge/recommendation/*`、`contracts/recommendation.ts`、迁移 `1762700000000`/`1762800002300`、`RECOMMENDATION_V1` 默认关 |

| 日期 | 功能 | 事件 | 说明 |
| --- | --- | --- | --- |
| 2026-11-10 | F1-F4 | 建档 | 需求澄清 / 技术方案 / 任务规划三分册齐全 |
| 2026-11-10 | F5 | 建档 | 需求澄清（01 分册）已完成 |
| 2026-11-10 | F5 | 变更 | 需求澄清 v1.1：新增大纲自动提取能力（Extension） |
| 2026-11-10 | F6 | 建档 | 需求澄清（01 分册）已完成 |
| 2026-11-10 | F7 | 建档 | 需求澄清（01 分册）已完成 |
| 2026-11-10 | F5 | 变更 | 技术方案 + 任务规划（02/03 分册）已出 |
| 2026-11-10 | F6 | 变更 | 技术方案 + 任务规划（02/03 分册）已出 |
| 2026-11-10 | F7 | 变更 | 技术方案 + 任务规划（02/03 分册）已出 |
| 2026-11-11 | F5 | 上线 | 数据层+引擎层+接口层实现，24 项单测通过，蓝图已注册 |
| 2026-11-11 | F6 | 上线 | 推衍引擎+随机系统+多线程隔离+接口+SSE 实现，35 项单测通过，蓝图已注册 |
| 2026-11-12 | F7 | 上线 | 剧情树引擎+生成解析器+接口+前端面板（Canvas 可视化/联动/导入导出）实现，82 项单测通过，蓝图已注册，浏览器端到端验证通过 |
| 2026-11-12 | F8 | 上线 | 角色版图模块（图谱构建/布局/多维筛选/成长线/力导向可视化）实现，13 项任务全部完成，289 项全量测试通过，浏览器多视口验证通过 |
| 2026-11-13 | F9 | 上线 | 角色头像与连线配色模块（形象特征池/头像生成 API/实时同步/关系连线唯一配色）实现，全量测试通过（含 F8 回归后总基线 360 项），交付小结已出 |
| 2026-11-16 | M2 | 建档 | 需求澄清（01 分册）已完成，覆盖修订 / 版本 / 评论 / 待办 / 通知 / 审计六项子功能 |
| 2026-11-16 | M2 | 上线 | 修订/版本/评论/待办/通知/审计六项子功能全部落地，API 88 项测试全绿，E2E 16/16 全绿（含 axe 无障碍），DoD #1~#12 逐条核对通过 |
| 2026-11-16 | M3a | 建档 | 需求澄清 / 技术方案 / 任务规划三分册齐全，覆盖任务队列 + SSE 推送 + AI 生成待审修订闭环 |
| 2026-11-17 | M3a | 上线 | AI 创作基座 A1~A11 全部完成：任务队列 + SSE 进度 + AI 生成待审修订集 + 接受写入正文闭环；E2E 23/23 全绿，DoD #D1~#D13 全部通过（D12 四档视口+键盘/读屏经 Playwright 原生驱动采集）；修复接受 AI 修订未写正文缺陷 |
| 2026-11-18 | M3b | 建档 | 需求澄清（01 分册）已完成，覆盖 Agent 配置实体 / 工具注册表 / 工具-Agent 绑定 / 前端管理面板 / 发起任务解析执行 Agent；本期先做创作工具 Agent，Coze 接入留后续 |
| 2026-11-18 | M3b | 上线 | Agent 配置与管理 B1~B8 全部完成：`ai_agents`/`ai_tools` 数据层 + 契约 + AgentService + 发起任务解析 + REST 接口 + 前端「Agent 管理」面板；API 172/172 全绿，DoD #D1~#D11 全部通过（D9/D10 经 Playwright 四档视口 + 键盘/aria 采集）；修复 Vite 预构建缓存致面板数据加载失败 |
| 2026-11-18 | M3c-1 | 建档 | 需求澄清（01 分册）已完成，覆盖剧情树（树+图混合）/ 可视化与分组自动布局 / 推衍步进与人工确认回写；章节与角色挂接本期不做；大纲与章节文本自动建树列为第二阶段 |
| 2026-11-18 | M3c-1 | 变更 | 技术方案 + 任务规划（02/03 分册）已出：新增 8 张表、`ai_tasks` 增加 `scope='plot'` 作用域、推衍候选人工确认回写、前端中央「剧情」页签；编码拆为 C1~C13 |
| 2026-11-18 | M3c-1 | 编码 | 后端 C1~C7 完成：8 实体 + 3 个迁移（含起点节点弱引用）、契约 plot.ts、剧情树服务/控制器 16 路由、导入导出、ai_tasks scope=plot 处理器分支、推衍会话/步骤/候选/确认回写 8 路由；单测与 e2e 全绿，并同步修正 M3b 种子工具断言（4→6）；C8~C13 待启动 |
| 2026-11-18 | M3c-1 | 上线 | 第一阶段 C1~C10 完成：中央「剧情」页签 + 画布（三类连线/拖拽/缩放/自动布局撤销/搜索/导入导出）+ 列表键盘路径 + 推衍面板（步进/分支/候选确认）；前端组件单测 42/42、API E2E 11/11、Playwright 5/5（四档视口 + axe 0 violation）、`pnpm run ci` 全绿；DoD D1~D22 通过 |
| 2026-11-19 | M3c-1 | 上线 | 第二阶段 C11~C13 完成：自动建树草稿 5 接口 + `plot_generate` 任务链 + 覆盖/追加事务提交与审计 + 前端预览编辑/二次确认/失败降级；API E2E 19/19、前端剧情 50/50、Playwright 7/7、`pnpm run ci` 58 文件 / 362 用例全绿；DoD D23~D25 通过 |
| 2026-11-20 | M3c-2 | 建档 | 角色版图 F1 需求澄清已定稿：多视图、手动与 AI 候选建图、角色资料与关系、成长线、头像与逐线配色、归档恢复及 22 项 DoD；F2/F3/F4 未启动 |
| 2026-11-20 | M3c-2 | 方案定稿 | F2 技术方案定稿：11 张数据表、45 个端点（8 组）、契约入 packages/contracts、复用 ai-task 队列与 SSE、导入导出两阶段版本化 JSON；F3/F4 未启动 |
| 2026-11-20 | M3c-2 | 方案修订 | 归档正文标记由章节级升级为段落级锚点：正文块级 pid、新增 character_text_anchors/character_archive_scans、端点数 45→48、F1 新增 D23~D28；涉及 editor-schema 正文契约变更，需回归 M1/M2/M3c-1 |
| 2026-11-20 | M3c-2 | 需求确认 | 个人剧情含显式指定的专属剧情节点（仅隐藏节点本身、结构不变、可开关查看）；关系类型定为 5 组 23 类；F2 增至 v1.2，新增 plot_node_character_owners 与 50 个端点，F1 新增 D29~D31 |
| 2026-11-20 | M3c-2 | 方案定稿 | 属性定为键值数组（≤20 条）、头像接受占位图验收、pid 架构例外经 ADR-0003 批准并写入系统设计 §6.1；F1 v1.4、F2 v1.3，全部开放项关闭，可进入 F3 |
| 2026-11-20 | M3c-2 | 任务规划 | F3 定稿：50 个任务（T01~T50，L0 契约 5 / L1 数据 4 / L2 服务 11 / L3 接口 10 / L4 前端 11 / L5 回归 9），7 条并行车道、G1~G6 汇合点，D01~D31 全覆盖；F2 升至 v1.4 用附录 A 澄清 6 项实现歧义 |
| 2026-11-20 | M3c-2 | 编码 | L4 前端 T31~T41 完成：角色页签/画布/列表/归档三视图、资料与关系/成长线/AI 候选/归档影响面板、编辑器 roleMarks 装饰层与 Markdown 等价路径、剧情归档开关与节点归属、导入导出；前端 34 文件 / 232 用例、typecheck/lint/build 全绿；详见 [04-实施记录](./M3c-2-角色版图/04-实施记录.md) |
| 2026-11-20 | M3c-2 | 上线 | L0~L5 全部完成：契约/数据/服务/接口/前端/集成回归交付，D01~D31 逐条有证据；§10.2 回归矩阵 14 项、三套 API E2E（36+6+4 用例）、浏览器 E2E 11 用例全绿；100 角色/150 关系性能达标（board 17ms、筛选 56ms）；全量 93 文件 / 732 用例、`pnpm run ci` 全绿；详见 [05-验证结论](./M3c-2-角色版图/05-验证结论.md) |
| 2026-11-20 | M3c-2 | 变更 | 补齐 L5 遗留的「新建角色 / 随机资料 / 建关系」工具栏入口（`character-create-panel.tsx`，新增 5 条组件测试），新建角色自动补入当前视图；全量 94 文件 / 737 用例、浏览器 E2E 11 用例保持全绿 |
| 2026-11-20 | M3c-3 | 建档 | 知识库 F1 需求澄清已定稿：双层素材库与作品引用、五类条目自动结构化入库、四维检索与标签、回收站、Markdown 导入导出与整库备份，共 30 项 DoD；F2/F3/F4 未启动 |
| 2026-11-21 | M3c-3 | 需求确认 | F1 升至 v1.1，三项开放问题关闭：单文件 20 MB 上限、合并恢复同名不同内容按冲突策略处理、灵感自动关联最多 3 条；D03/D12/D25 同步补强 |
| 2026-11-21 | M3c-3 | 方案定稿 | F2 技术方案升至 v1.1 定稿：三项评审项关闭（失效引用删除前另存 + 快照兜底、D19 接真实模型并作为上线门禁、时间检索支持创建与更新），可进入 F3 |
| 2026-11-21 | F3 | 整改完成 | 在线体验在旧 Flask 底座已有实现基础上完成技术方案对齐：R1–R9 全绿（72 项 pytest + `pnpm run ci`），含破坏性变更（路由/字段/SSE 事件/鉴权统一）、错误脱敏、stream→run 降级、重试按钮；详见 [F3 任务规划 §七](./F3-在线体验/03-任务规划.md) |
| 2026-11-21 | F11 | 建档 | 多平台 Agent 协同 F1 需求澄清定稿：Flowise + FastGPT + n8n 单角色闭环、白名单字段自动写回与逐字段撤销、结果及引用归档、Coze 新任务回退；F2/F3/F4 未启动 |
| 2026-11-21 | F11 | 方案定稿 | F2 技术方案定稿：复用 `ai_tasks` 新增 `role_profile` 作用域、统一通道端口与 Flowise/Coze 适配、FastGPT 引用快照、写回单 + 字段行、归档 outbox 与独立队列、独立 Compose profile；F3/F4 未启动 |
| 2026-11-21 | F11 | 任务规划 | F3 任务规划定稿：T01–T22 覆盖 F2 §11.1 六阶段，六条并行车道（L1 契约/数据 → L6 前端/部署），T22 最终门禁，CI 门禁 `pnpm run ci`；F4 未启动 |
| 2026-11-21 | F5 | 重构版上线 | 按 React19+NestJS+TypeORM 重写知识库 R-T1~R-T8 全部完成：契约/实体/migration + service（CRUD+检索+去重）+ 引擎层（parser/outline/linker）+ Markdown 导入导出 + controller（3.1~3.9）+ 前端 KnowledgePanel + 工作台知识库 tab；后端知识库 84 单测全绿、web 全量 162 全绿、API 端到端闭环 PASS（登录→预览→入库→检索→详情）；DoD #1~#15 + MD-1~MD-14 逐条核对通过 |
| 2026-11-21 | F11 | 上线 | F4 编码实施与演示验收完成：A01–A12 全绿，真实三组件（Flowise + FastGPT + n8n）跑通主闭环，Coze 回退通道验证通过，`pnpm run ci` 全绿；详见 [F11 演示验收](./F11-多平台Agent协同/04-演示验收.md) |
| 2026-11-21 | F12 | 建档 | 工作流管理模块已实现：`modules/workflow_management/` 四层结构（types / store / service / routes），承接 Coze 工作流导入与全生命周期管理，测试 `tests/test_workflow_*.py` 全绿 |
| 2026-11-21 | F1/F2/F4 | 状态同步 | 文档状态由「规划中」同步为「已实现」：F1（agent_management / 资源导入）、F2（work_manager / project_store / 访问码鉴权）、F4（config_loader / 站点配置）均已注册并实现 |
| 2026-11-21 | F5-F9 | 状态同步 | 需求澄清文档状态统一为「已实现（2026-11-21 同步）」：F5/F6/F7 由「规划中」改「已实现」，F8/F9 由「已定稿」改「已实现」 |
| 2026-11-25 | M3c-3 | 上线 | F4 编码实施闭环：L1~L5 全部完成（T05~T42），API E2E 三份 spec 24 用例、浏览器 E2E 6 用例、服务/契约/控制器单测 359 用例、前端单测 184 用例全绿；DoD D01~D30 共 29 条通过，D19 真实模型门禁遗留（M3b 关联）；产出 [04-实施记录](./M3c-3-知识库/04-实施记录.md) 与 [05-验证结论](./M3c-3-知识库/05-验证结论.md) |
| 2026-11-25 | M3c-3 | 设计变更 | C1 变更分析定稿 [06-设计更新-11类扩展与判定重构](./M3c-3-知识库/06-设计更新-11类扩展与判定重构.md)：条目类型扩至 11 类、四类 structured 字段就地改名且存量降级、LLM Few-shot 判定 + 规则兜底；F4' 任务规划 [07-变更任务规划-11类扩展](./M3c-3-知识库/07-变更任务规划-11类扩展.md) 定稿（R01~R16），待编码 |
| 2026-11-28 | M4 | 上线 | 迁移切换 T1~T15 全部完成：缺口清点、9 类旧端点迁移（F6 房间模型 / plot sync-room / Agent 管理入口 / 工具开关与版本回滚 / 作品级 LLM 参数 / 上传与工作流 / role_map / 知识库旧端点 / Coze 工作流）、旧数据分类映射与迁移脚本、数据校验、唯一写入方 cutover、旧代码清理归零；验收见 [M4-迁移切换验收报告](../05-测试与验收报告/M4-迁移切换验收报告.md) |
| 2026-11-29 | M-Ed-1/2 | 建档 | 写作工作台选区菜单（M-Ed-1）与 AI 内联（M-Ed-2）：需求 / 方案 / 任务三分册齐全（T01–T31，24 人日，含右键强化 P0 三项）+ 契约与迁移清单；配套交互细则、接口与时序、组件测试用例三篇落于 `01-产品与设计/`。当前未编码 |
| 2026-11-29 | 文档合并 | 变更 | 合并仓库 `docs/`：新增 M4 迁移切换档案 33 篇、M3c-3 04/05/06/07 分册、M4 数据校验与验收报告、数据库迁移记录、力导向布局文档；F1/F2/F3/M3c-3 同名文档按较新版本归并，索引同步 |
| 2026-11-29 | M3c-4 | 建档 | 剧情增强 01 需求澄清定稿：A 组分支与版本 / B 组角色接入 / C 组正文锚点三组 P0，DoD D1–D25，含 7 项开放决策；02/03 未启动 |
| 2026-11-30 | M3c-4 | 决策确认 | 01 升 v1.1：七项范围决策全部确认（分支一层、版本自动触发点、回滚线性历史、导出含分支等），DoD 扩至 D1–D26；02/03 未启动 |
| 2026-11-30 | M3c-4 | 方案定稿 | 02 技术方案定稿：3 支迁移（分支与版本 / 会话角色引用 / 正文锚点）、分支作用域与守卫、全树版本快照与线性回滚（保留节点 id）、导出 v2 兼容 v1、角色一跳解析；01 升 v1.2 澄清单分支视图 |
| 2026-11-30 | M3c-4 | 任务规划 | 03 定稿：T01–T17、6 条并行车道（约 28 人日、关键路径 16 人日）、5 个汇合点、DoD D1–D26 全量覆盖；登记为 W10/批次 H，未编码 |
| 2026-12-02 | M3c-4 | 评审 | 04 初次评审：结论不通过；P0 迁移序号、回滚删除锚点/归属、重建顺序、挂载删除 |
| 2026-12-02 | M3c-4 | 修订和复审 | 01/02/03 升 v1.3/v1.1/v1.1：迁移 176180、差量回滚、挂载 SET NULL、插入顺序与逐项估时；05 复审通过（待维护人确认），关键路径 17.5 人日 |
| 2026-12-02 | M3c-4 | 上线 | T01~T17 全部完成：分支与版本、角色接入、正文锚点三组能力交付；`pnpm run ci` 277 文件 / 2605 用例全绿，定向 API e2e 6/6，浏览器 E2E 本期 5 条全绿，D1–D26 逐条通过；产出 [06-实施记录](./M3c-4-剧情增强/06-实施记录.md) 与 [07-验证结论](./M3c-4-剧情增强/07-验证结论.md) |
| 2026-12-02 | M-Ed-3 | 任务规划 | 03 定稿：T01–T10 拆解（约 6.8 人日），按「测量 → 视口插件 → 装饰源 → 降级 FSM → 状态栏 → 接线 → 性能基准」推进；范围新增评论锚点内联装饰，待编码 |
| 2026-12-02 | M-Ed-1/2 | 评审 | 04 评审记录：结论不通过；P0 档案状态与代码不符、scope 枚举漏 workflow_run/character_map、AI 组可见性与 DoD 冲突、24/36 估时不一致 |
| 2026-12-02 | M-Ed-1/2 | 修订和复审 | 01/02/03 升 v1.1、契约升 v1.2：AI 组四/五组、scope 7 值、§十 实现状态、全量 36/剩余 24；05 复审通过（待维护人确认） |
| 2026-12-02 | M-Ed-1/2 | 代码补项 | T01 候选文本上限 20,000、T18 `selection_text` 权威比较；typecheck 通过，Vitest 受沙箱限制未执行 |
| 2026-12-02 | M-Ed-1/2 | 合并远端 | 合入 b9ec11e：T01–T31 实现、04 实施/05 验证、接口契约 editor 分组；评审记录迁 06/07，状态改“已实现，待验收” |
| 2026-12-01 | M3c-5 | 建档 | 知识库增强 01/02/03 首版：标签治理与自动打标、生成前供给、引用账本三组 P0，D1–D20，T01–T14（约 28 人日）；登记为 W11/批次 I，待评审未编码 |
| 2026-12-01 | M3c-5 | 评审 | 04 评审记录：§七 8 项决策有条件通过，决策 1 需改为双域标签；同日维护人确认，复审判定通过，01/02/03 与设计稿已修订，总估时 30.5 人日 |
| 2026-12-05 | M3c-5 | 实施 | T06 建议 provider 完成：`knowledge/tag-suggestion/` 模块移植词典 / 类型 / 解析真源，规则层长词优先（基础 0.85 + 分类先验）、LLM 层 8 秒超时 fail-open（`llm_dropped=true`）、合并 ≤8 建议 / ≤3 新候选；装配端口 `KNOWLEDGE_TAG_SUGGESTION_PROVIDER` 注册进 knowledge 模块；新增 12 条单测（含超时注入） |
| 2026-12-05 | M3c-5 | 实施 | T07 建议服务与端点完成：`POST /entries/:entryId/tags/suggest` 与 `.../suggestions/decide`（开关关闭 503）；限流同一作者每分钟 10 次 → 429；展示 0.6 / 预填 0.8 双阈值；`apply_prefill` 只追加 ≥0.8 受控词；decide 幂等、反向 409；worker 接入 provider、入库成功后投递 `tag_suggest` 作业；新增 8 条单测 |
| 2026-12-06 | M3c-5 | 实施 | T08 标签管理页与建议 UI 完成：契约新增 `tagSearchQuery`/`TagSearchResult`；后端补 `GET /tags/search`（开关关闭 503）；前端新增 `knowledge-tag-v2`/`knowledge-injection` 两个 flag；`tag-manager.tsx` 管理页（七类分组/搜索/合并/禁用/空态）+ `tag-suggestion-panel.tsx` 建议区；组件测试 78 文件 / 752 例全绿、`pnpm run ci` 303 文件 / 2908 例全绿 |
| 2026-12-06 | M3c-5 | 实施 | T10 注入前端完成：`knowledge-injection` flag（默认关）；`generation-selection.ts` store + `generation-bar.tsx` 确认条（按加入顺序、注入包 fail-open、成功清空）；`drawer-entry-card`「加入生成」入口 + `knowledge-drawer` 接线；`workbench-page` 挂载并把注入包写入 `input_summary.knowledge_injection`；新增 21 条单测、Playwright 主路径 2/2 全绿、`pnpm run ci` 全绿 |
| 2026-12-06 | M3c-5 | 实施 | T13 引用展示 UI 完成：`knowledge-refs` 前端开关（默认关，D18）；管理页卡片「另有 N-1 处」与详情「被 N 个作品引用，共 M 次」（可展开作品名）；抽屉卡片与预览同步引用信息；删除确认弹窗逐条列出标题/总次数/引用作品名并提示「可在回收站恢复」，预检失败降级为「删除仍会执行」；组件测试 138 文件 / 1186 例全绿、`m3c5-knowledge-refs.spec.ts` 主路径 2/2 全绿 |
| 2026-12-06 | M3c-5 | 实施 | T12 引用预检与删除完成：契约新增 `knowledgeReferencesPreviewSchema`；`references.service.ts` 新增 `previewReferences`（`knowledge_work_refs` 联 `works` 取标题、`ref_count` 按作品聚合降序、跨作者/不存在 404）；端点 `GET /entries/:entryId/references`；软删/彻底删除继续返回 `referenced_by` 兜底；新增 6 例测试、契约 build 与 api typecheck 通过 |
| 2026-12-08 | M3c-5 | 收口 | T14 集成回归闭环 KNOWN-01（processor 接线注入渲染与事件 meta）、D1–D20 逐项核对；T15 D19 P95 基线对比完成：新增 `bench:refs` 压测脚本，代码基线 `764a956` vs HEAD 实测——列表 P95 96.5% 零回归、详情双口径 PASS（绝对增量 +1.0~1.6ms）、预检 6.74ms；产出 [性能基线报告](./M3c-5-知识库增强/性能基线报告.md)；**M3c-5 T01–T15 全部交付，状态改「已交付」** |
| 2026-12-01 | M3c-6 | 建档 | 剧情增强二期：合并 2.14–2.19 六项设计，D1–D20、35 个端点、T01–T25（约 59.5 人日），登记为 W12/批次 J，待评审未编码 |
| 2026-12-01 | M3c-6 | 评审 | 04 评审记录：§七 有条件通过，六份设计评审为硬前置；P1 先行约 34.5 人日、P2 约 27 人日；复审通过前不启动 T01 |
| 2026-12-01 | M3c-6 | 设计评审 | 05 设计评审 A-B：章末钩子与读者信息差两份设计有条件通过（A-01–A-05、B-01–B-06），修订后复审；C–F 待评审 |
| 2026-12-01 | M3c-6 | 设计评审 | 06 设计评审 C：因果链体检有条件通过（C-01–C-06），修订后复审；D–F 待评审 |
| 2026-12-01 | M3c-6 | 设计评审 | 07 设计评审 D：角色弧光有条件通过（D-01–D-07），修订后复审；E–F 待评审 |
| 2026-12-01 | M3c-6 | 设计评审 | 08 设计评审 E：节拍表落树有条件通过（E-01–E-07）；同日修订并复审通过，E 待维护人确认；F 待评审 |
| 2026-12-01 | M3c-6 | 设计评审 | 09 设计评审 F：读者反馈有条件通过（F-01–F-07）；同日修订并复审通过，六份设计评审闭环，待维护人确认 |
| 2026-12-02 | M-Ed-6 | 建档 | 承接 [正文多类型批注与长期锚定探讨](../01-产品与设计/工作台壳层-卷UI4-批注与锚定探讨.md#part-ui4-anno) 与 ADR-0005：P0 统一读取/边注 + P1 知识引用/默认自动收录；T01–T09，约 16.5 人日，待评审未编码 |
| 2026-12-02 | M-Ed-6 | 评审 | 04 初次评审不通过：2 P0（`excerpt` 语义与正文零写入冲突、评论读模型整段前后文）、5 P1、4 P2；待修订后复审 |
| 2026-12-02 | M-Ed-6 | 修订和复审 | 01/02/03 升 v1.1：`excerpt` 不写正文、读模型截断、P0 无服务端缓存、评论 stale/多段、删除 `citation_count` 契约；T01–T10 约 18.5 人日；05 复审通过（待维护人确认） |
| 2026-12-02 | 多个档案 | 收口 | 文档盘点 v1.1 整改：M3c-4、M-Ed-1/2、M3c-6 维护人确认，知识库双域标签确认，RA-0/RA-1 与 ADR-0004 补评审记录；同步 M3c-5/M3c-6 状态 |
| 2026-12-03 | M5 | 建档 | 新增范围与验收：浏览器矩阵、性能门槛、备份恢复目标、回滚验收口径；12 条 M5 验收；02/03 待建 |
| 2026-12-03 | M5 | 方案与任务 | 02 技术方案、03 任务规划：T01–T10、G0–G5、40 人日；登记 W9 |
| 2026-12-04 | M-Ed-3 | 上线 | T01–T10 全部完成：装饰视口化（roleMarks/评论锚点/AI 预览/pid 高亮共用视口区间）、L0–L3 降级阶梯与状态栏控制、跳转强制升级、编辑器接线；web 126 文件 / 1039 用例、API 143 文件 / 1497 用例、med3 E2E 5/5 通过；TC-ED3-01~09 逐条有证据（3 条 ⚠️ 由单测覆盖）；详见 [05-验证结论](./M-Ed-3-装饰层视口化/05-验证结论.md) |
| 2026-12-04 | M-Ed-3/4 | 实施 | T04–T06 完成：联动事件/左右栏订阅（150ms 防抖、不抢焦点 D10）、快捷键注册表/冲突检测（编辑器聚焦作用域）、键位设置/恢复默认（改键生效 D11）；修复联动插件状态跨实例共享 BUG；med4 E2E 4 用例全绿，`pnpm run ci` 全绿（commit 6ace4e2）；D10/D11/D12 逐条有证据；详见 [05-验证结论](./M-Ed-3-4-编辑器性能与联动/05-验证结论.md) |
| 2026-12-05 | M-Ed-3/4 | 实施 | T06 设置页 UI（改键界面）接线：`ShortcutsSettingsModal` + 样式 + 10 单测，`editor-status-bar`「键位」按钮，`editor-pane` 接线（setter + 回调 + 弹窗）；`src/editor` 55 文件 / 496 用例全绿；04/05 升 v1.1，状态「T01–T06 全部完成含设置页 UI」 |
| 2026-12-05 | M-Ed-3/4 | 收口 | T07 全量回归通过：`pnpm run ci` exit 0（vitest 全量 300 文件 / 2844 用例 + api real PostgreSQL/Redis + web build 全绿），G4 门禁全部满足；T08 文档收口：04/05 升 v1.2、分册 README 升 v1.4，状态改「已交付（T01–T08 全部完成）」；详见 [05-验证结论](./M-Ed-3-4-编辑器性能与联动/05-验证结论.md) |
| 2026-12-16 | M5 | 交付 | T01–T10 发布质量门禁：性能采样（接口 P95 175.06ms/SSE 6.43ms/50 并发 0 错误/队列上限 8/编辑器 2k-10k-20k/千章 28.08ms）、章节树窗口化、8 页面 axe 0 serious-critical、安全复查（critical 0）、备份恢复 RTO 2.69s、应用回滚 3.58s；6 份验收报告 + [发布回滚手册](../07-上线与运维/M5-发布回滚手册.md)；详见 [M5 验收报告](../05-测试与验收报告/M5-验收报告.md) |
| 2026-12-05 | M-Ed-3/4 | 验收 | 浏览器 E2E 在 HEAD `0195e39` 复跑通过：`pnpm exec playwright test med4` 4 passed（1.3m，D10 联动不抢焦点 / D11 默认键位聚焦生效与改键生效 / D12 关闭开关不渲染联动卡片）；范围澄清：任务规划正式任务表仅 T01–T08，未定义部署任务，经确认本期收口无需部署；分册 README 升 v1.5 |
| 2026-12-05 | M-Ed-3/4 | 修正 | 清除误述的任务编号：该分册任务表只有 T01–T08，此前把「浏览器 E2E 验收」误标为不存在的 T10（收口决策亦被表述为 T09 部署）；统一改为描述性表述，分册 README 升 v1.6 |
| 2026-12-12 | M3c-7 | 实施 | T01–T06 完成：契约 `subgraph.ts`（四任务类型 / 预算 300–800 / maxNodes 8 / maxEdges 12 / `subgraphContextSchema`）+ `AI_SUBGRAPH_INJECTION` 默认关；数据源快照 6 次批量查询无 N+1、跨作品隔离；四类种子（含 RA-4 章节出场）、P0/P1 硬关系 1 跳、P0–P3 打分稳定排序；标签 boost 50 不压硬关系；8/12 截断与 7 步降级、三块模板渲染 |
| 2026-12-12 | M3c-7 | 实施 | T07–T09 完成：预览接口 `POST /works/:workId/subgraph/preview`（归属 404、开关关闭空子图、无种子 `no_seed`、异常 `source_error` fail-open）；任务接入写 `input_summary.subgraph` 与 `progress{subgraph_built}`，编排层取 `rendered` 填 `{{relation_subgraph}}`；性能 100 角色 / 150 关系 `build` P95 < 150ms，里程碑回归 76 文件 / 801 用例全绿 |
| 2026-12-12 | M3c-7 | 收口 | T10 文档收口：新增 [04-实施记录](./M3c-7-子图注入/04-实施记录.md)、[05-验证结论](./M3c-7-子图注入/05-验证结论.md)（D01–D14 逐条证据、性能与开关回滚演练）；分册 README 升 v1.2；**M3c-7 T01–T10 全部交付，状态改「✅ 已交付」，开关默认关闭待灰度** |
| 2026-12-14 | M-Rec-1 | 交付 | T01–T08 全部完成，门禁 G0–G4 通过：契约 + 事件存储 + 开关；一跳硬召回 + graph max 合并；六项权重打分 + 多样性/截断 + 缓存；recommend + events API（fail-open、跨作品 404、限流）；面板八态 + 理由展开 + 换一批；GenerationExtras + 确认条双向同步 + 查看抽屉保活；测试与性能（单测 65 + e2e 7 + 面板 14 + 性能 P95=7.27ms）；新增 [04-实施记录](./M-Rec-1-智能推荐/04-实施记录.md)、[05-验证结论](./M-Rec-1-智能推荐/05-验证结论.md)（D01–D12 逐条证据）；**M-Rec-1 全部交付，状态改「✅ 已交付」，开关 `RECOMMENDATION_V1` 默认关闭待灰度** |
| 2026-12-15 | M3c-6 | 实施 | L0 章末钩子 T01–T03 交付：T01 迁移 `1762800000000-chapter-hooks` + `ChapterHookEntity` + `chapter-hook.ts` 契约（单测 24/24）；T02 章序工具 + 体检 HK-01–06 + 服务 + 6 端点 + `PLOT_HOOKS` 开关（单测 34/34）；T03 前端三入口（章节树徽标 + 编辑器「本章钩子」面板 + 作品级「钩子」视图）+ 6 方法 client 封装（单测 26/26，受影响既有前端测试 35/35 无回归，typecheck/lint/build 全绿）；保存只写 chapter_hooks 不触发章节版本；T04（测试与回写）待启动 |
| 2026-12-15 | M3c-6 | 实施 | L0 章末钩子 T04 交付：API 集成测试 `plot-hooks.e2e-spec.ts` 11/11（端点/鉴权/开关/状态机/D1 上限 409/D2 体检 HK-01–03/D3 列表过滤）；修复 `chapterHookListQuerySchema.strength` 字符串参数被拒（改 `z.coerce.number()`）；contracts 重建 + typecheck/lint 全绿；**L0 章末钩子 T01–T04 全部交付，D1–D3 通过，B0 批次退出条件满足** |
| 2026-12-15 | M3c-6 | 实施 | L1 读者信息差 T05 交付：迁移 `1762800000100-plot-facts`（`plot_facts` + `plot_fact_events`，全部 FK/CHECK + 3 索引）+ `PlotFactEntity`/`PlotFactEventEntity` + `plot-fact.ts` 契约（事件类型/知识状态/状态枚举、事实与事件、建改与追加请求、矩阵、地图、列表查询 schema，上限 50）；契约单测 15/15、迁移隔离库 12/12 全绿，typecheck/lint/build 全绿；**D4 通过，L1 读者信息差 T05 完成** |
| 2026-12-16 | M3c-6 | 实施 | L1 读者信息差 T06 交付：`plot-facts-replay.ts`（按章序重放事件 → 角色/读者状态，含矩阵截断）+ `plot-facts-checkup.ts`（F-01–05 体检）+ `plot-facts.service.ts`（矩阵/体检/地图编排，注入 DataSource）；契约补体检 issue/汇总/响应/查询与矩阵列表 schema；单测 55/55（契约 19 + 重放 10 + 体检 16 + 服务 10），typecheck/lint/build 全绿；**L1 读者信息差 T06 完成（T07 接口待实施）** |
| 2026-12-16 | M3c-6 | 实施 | L1 读者信息差 T07 交付：`plot-facts.controller.ts`（11 端点，静态段 overview/matrix/checkup 先于 `:factId`）+ 服务层补 9 方法（事实 CRUD + 事件追加/列表/删除 + overview，注入 `@Optional() AuditService`）+ 契约补 `plotFactOverviewListSchema` + `PLOT_INFO_GAP` 开关；单测 36/36 + API 集成测试 15/15（真实 PostgreSQL，覆盖 I-01/I-06/I-08/I-13），typecheck/lint/build 全绿；**L1 读者信息差 T05–T07 已交付（T08 前端 / T09 测试与回写待实施）** |
| 2026-12-16 | W28 | 已交付 | 功能常量与设置面板 T01–T08 交付：T01 契约 `feature-settings.ts`（65 项注册表、7/26/32、6 契约锁定项、`validateFeatureSettingRegistry`、设置 API 契约，单测 19/19）；T02 迁移 `1762800000600-feature-settings` + `SiteConfigEntity.feature_settings` + 列级更新防覆盖（隔离库 6/6）；T03 `FeatureSettingsService`（默认 + 覆盖、脏值忽略、`hard_max` 钳制、60 秒缓存写后失效、逐键审计，逻辑 16 + 服务集成 9）；T04 三端点与 `FEATURE_SETTINGS_PANEL`（默认关，关闭 404）+ e2e 8/8；T05–T08 设置页、`FeatureSettingsProvider` 与 7 项运行时接入、`open_settings` 深链迁移、web 1420 用例与 settings e2e 2 条、全量回归；G1–G5 通过 |
| 2026-12-16 | W17 | 实施中 | 剧情 P1/P2 首切片 T01–T03 分叉推衍交付：T01 迁移 `1762800000700-plot-derive-forks`（`plot_derive_forks`、每步 1–3 序号唯一、会话/步骤级联、任务与采纳节点弱引用）+ `PlotDeriveForkEntity` + 契约分叉段（单测 3/3）；T02 `PlotForkService` 创建 2–3 条并行生成、只在暂停点分叉、每步 ≤3 与会话 ≤12 超限 409、续推单条、失败回落 `draft` 且不影响其他分叉、比较接口（服务 10/10）；T03 采纳回写主树/分支复用节点写入口、推进树版本并存版、重复采纳幂等、丢弃只读（e2e 5/5）；五端点与 `PLOT_DERIVE_FORK` 默认关（关闭态 404）；真实 PostgreSQL + Redis 实测受影响剧情/处理器 32/32、契约 381 全绿；**剩余 T04–T09（增量建树、可观测性、节点到正文、测试灰度）** |
| 2026-12-16 | W17 | 实施中 | 剧情 P1/P2 T04–T05 增量建树与差异合并交付：T04 迁移 `1762800000800-plot-generation-diff`（草稿 `source_range` / `diff_json` / `merge_key` / `merge_result` + `(work_id, created_at)` 索引，隔离库 up/down/up 通过）+ 契约增量建树段（区间请求、三类差异项含 `match_reason` / `match_score` / `changed_fields` / `parent_item_id` / `parent_node_id`、合并请求与响应，单测 +4）+ `plot-diff.ts` 纯函数（标题完全相同 → 来源章节相同 → 相似度 ≥0.75；待删只统计区间锚点，无锚点节点不误删，单测 8）；T05 `PlotDiffService` 区间按卷序章序解析（跨度 ≤20，反序/无章序 422）、复用 `plot_generate` 草稿链路与 `PLOT_DIFF_MERGE` 默认关、差异首次预览计算落库、默认只追加、逐条修改/删除与手工改挂、合并前采样存版可回滚、非叶子删除 409 且同批修改随事务回滚、合并指纹幂等（服务 7/7、e2e 5/5）；**剩余 T06–T09（可观测性、节点到正文、测试灰度）** |
| 2026-12-16 | W17 | 实施中 | 剧情 P1/P2 T06–T07 树的可观测性交付：T06 迁移 `1762800000900-plot-node-status`（`plot_nodes` 增 `derived_status` / `manual_status` / `status_source` + 四态/来源三 CHECK，按锚点回填存量，隔离库 up → undo（列归零）→ up）+ 契约可观测性段（四态枚举、体检问题/汇总/查询、PATCH 状态请求响应、节点只读状态字段，单测 +3）+ `plot-node-status.ts` 推导纯函数（无 active 未落笔 / 有 active 且有失效在写 / 有 active 无失效已落笔 / 已定稿仅手写，4 用例）+ `plot-health.ts` 四条体检纯规则（孤立节点、线性断链、时间倒挂、分支未闭合，6 用例）+ `PlotHealthService`（只读体检、≥500 节点缓存 5 分钟与 refresh、手改状态审计、锚点变更只重算 derived 不覆盖手改，9 用例）；T07 前端节点状态徽标、检查器手改与清除手改、作品级「体检」面板（跳转/忽略/关闭，`plot.health` 默认关，404 优雅降级）；两端点与 `PLOT_NODE_HEALTH` 默认关（e2e 4/4）；真实 PostgreSQL + Redis 实测剧情模块 272 用例、剧情 e2e 32 用例全绿；**剩余 T08–T09（节点到正文、测试灰度）** |
| 2026-12-16 | M3c-8 | 建档 | 补齐 W17 功能档案 [M3c-8 剧情强化P1P2](./M3c-8-剧情强化P1P2/README.md)：01 需求 D01–D09、02 技术方案三次迁移/契约三段/10 端点/三开关、03 任务 T01–T09 共 20.5 人日；状态「实施中（T01–T07 已交付，T08–T09 待实施）」；记录分叉 `result_*` 快照与保留线性步骤的偏差；本轮仅补档案与索引 |
| 2026-12-16 | W18 | 实施中 | 知识库 P1/P2 首切片 T04–T05 列表可扫读交付：T04 契约 `knowledge.ts` 增 `preview`（`type` / `lines[]` ≤3 行 × ≤120 字 / `badge`）与 `flags`（`has_refs` / `stale` / `private` / `needs_review`）可选字段 + 预览上限与 90 天降权常量（单测 +4）+ `knowledge-preview.ts` 纯函数（11 类专属预览行、旧 `sections` 结构化降级、原文首句兜底、状态簇 90 天边界，17 用例）+ 列表/详情接入 `KNOWLEDGE_PREVIEW` 默认关（关闭不输出新字段，e2e 5/5 覆盖关闭态 / 预览行 / stale+needs_review / 旧结构 / has_refs）；T05 前端三档密度（`kb.list.density` 本机记忆、非法值回退舒适、切换不重新请求列表、选中项回视口）、服务端预览与状态簇渲染、字段缺失降级标题 + 摘要、详情预览块、`knowledge.preview` 默认关；**剩余 T01–T03 条目生命周期与 T06–T07 私有条目与灰度** |
| 2026-12-17 | W18 | 已完成 | 知识库 P1/P2 T07 测试、性能与灰度交付并收口 W18：`env.switches.test.ts` 4 用例（三开关默认全关、单开不影响另外两个）；`knowledge-grayscale.e2e-spec.ts` 4 用例（全关预览字段不下发 + 生命周期/私有端点 404；仅开预览；仅开生命周期；仅开私有且私有条目不进全局列表）；`knowledge-preview.perf.test.ts` 性能门禁（50 条 preview+flags P95 ≤ 5ms）；`bench/knowledge.bench.ts` 增 ④ 预览列表场景（P95 27.08ms ≤ 300ms，相似度 P95 73.99ms、备份 2000 条 98.09ms，全部 PASS）；契约 33 文件 / 395、全量 API 237 文件 / 2408、web 174 文件 / 1452 全绿，lint 通过；迁移 63 条；**W18 T01–T07 全部交付** |
| 2026-12-17 | W21 | 已完成 | 章节导航强化 T01–T09 交付：迁移 `1762800001500-chapter-navigation-meta`（`chapters` 增 `stage` / `word_target` / `last_edited_at` / `search_text` + 两 CHECK + 修订/评论/待办三条聚合索引，存量回填）与 `1762800001600-chapter-navigation-volume-target`（`volumes` 增 `word_target` + CHECK、`chapters(work_id, position)` 索引），隔离库 up/down/up 通过；契约 `chapter-navigation.ts`（导航聚合、搜索 titles/body 分组与段落 pid、批量四动作 `move_to_volume` / `rename_sequential` / `split_volume` / `merge_chapters`、元信息、章节上下文，单测 7）；后端 `ChapterNavigationService` / `ChapterSearchService` / `ChapterBatchService` / `ChapterContextService` 与四开关 `CHAPTER_NAV_AGGREGATE` / `SEARCH` / `BATCH` / `LINKAGE` 默认关（关闭 404）；前端七个 `nav.*` 开关、健康度徽标、左栏三页签（知识库内嵌 + 只读大纲）、标题过滤与正文检索 + Ctrl+G、批量选择/重命名/拆卷/合并、拖拽与 j/k 键盘、剧情/知识联动降级；T05 合并单事务迁移章节级引用、重复 pid 锚点标失效、版本快照顺延与反馈区间去重；真实 PostgreSQL 17 + pgvector 0.8.0 与 Redis 8 实测 W21 后端新增 27 用例、受影响修订/版本/角色 38 用例、e2e 3 + 7 全绿；契约 34 文件 / 403、全量 API 254 文件 / 2496、web 180 文件 / 1469 全绿，迁移 66 条；**B3 编辑体验：W21 完成，W15 已随 M-Ed-5 交付，W26 待设计评审** |
| 2026-12-17 | W18 | 实施中 | 知识库 P1/P2 T06 作品私有条目与可见性交付：迁移 `1762800001300-knowledge-entry-visibility`（`knowledge_entries` 增 `visibility` / `home_work_id` + 两态 CHECK + `(owner_id, visibility)` / `(home_work_id, visibility)` 索引，按 `library_scope='work'` 回填，`home_work_id` 外键 `ON DELETE SET NULL` 保证作品删除不静默丢条目，隔离库 up/down/up 通过）；契约可见性枚举、摘要 `visibility` / `home_work_id`、创建入参与切换请求（`confirm` 必填）/响应；`KnowledgeEntriesService` 私有创建与 `setVisibility`（全局↔私有、标签按目标域重建、被引用 409、缺作品 400、幂等、写 `audit_logs`），全局列表/检索/统计/注入/引用按 `visibility='global'` 过滤、越权 404（7 用例）；`PUT /knowledge/entries/:id/visibility` 由 `KNOWLEDGE_WORK_PRIVATE` 默认关（关闭 404、入参被忽略，e2e 3/3）；知识库回归 8 文件 / 116 用例全绿；**剩余 T07** |
| 2026-12-17 | W18 | 实施中 | 知识库 P1/P2 T03 旧 `structured` 分批迁移与 dry-run 交付：契约迁移段（`entry_types` 限 article/paper/novel/inspiration、`limit` ≤200、按类型 scanned/migrated/failed/skipped 与样例、`dry_run` 默认 true）；`structured-migration.ts` 纯函数（字符串段落 / `sections` / 旧 paper 别名 / 字符串角色与情节线 / 旧 `completion` → v1.1 结构 + 契约 schema 校验，已符合跳过，9 用例）；`KnowledgeStructuredMigrationService`（按类型分批、写回新结构与 `search_text`、失败只标 `structure_status='failed'` 且保留旧结构与原文、limit 续跑，6 用例）；`POST /knowledge/maintenance/migrate-structured` 由 `KNOWLEDGE_MERGE_SUGGESTIONS` 默认关（关闭 404，e2e 7/7）；无新增迁移；**剩余 T06–T07** |
| 2026-12-17 | W18 | 实施中 | 知识库 P1/P2 T02 合并/撤销/失效引用清理交付：迁移 `1762800001200-knowledge-merge-snapshots`（快照表、`suggestion_id` 唯一索引、`(author_id, target_entry_id, undo_expires_at) WHERE undone_at IS NULL` 撤销索引，隔离库 up/down/up 通过）；契约 accept/ignore/undo/cleanup-refs 段（`KNOWLEDGE_MERGE_UNDO_DAYS=30`、清理预览上限）；`KnowledgeMergeActionsService`（接受合并：pending 未过期 + 同库校验 + 标签/引用/关联迁移 + 来源软删 + 写 30 天快照；撤销：按快照恢复来源字段/标签/引用/关联且只回退本次迁移行；失效引用清理：只删引用关系、`dry_run` 默认 true 可预览，10 用例）；`POST /knowledge/merge-suggestions/:id/accept|ignore`、`POST /knowledge/entries/:id/merge/undo`、`POST /knowledge/maintenance/cleanup-refs` 由 `KNOWLEDGE_MERGE_SUGGESTIONS` 默认关（关闭 404），e2e 6/6；全量 API 230 文件 / 2373 用例、契约 395 全绿；**剩余 T03、T06–T07** |
| 2026-12-17 | W18 | 实施中 | 知识库 P1/P2 T01 条目生命周期（合并建议表与相似度任务）交付：迁移 `1762800001000-knowledge-merge-suggestions`（建议表、四态/两端不同/score 三约束、pending 部分唯一索引、30 天过期）与 `1762800001100-knowledge-merge-job-kind`（`knowledge_jobs.kind` 扩 `merge_scan`），隔离库 up/down/up 通过；契约合并建议段（状态枚举、建议/列表/扫描请求响应，单测 +3）；`merge-similarity.ts` 纯函数（标题归一、摘要字符二元组 Dice ≥0.85、仅同类型、较早为 target，9 用例）；`KnowledgeMergeSuggestionsService`（扫描落库、`dry_run` 只算不写、重复扫描幂等、过期转 expired、默认只列 pending、作者隔离，8 用例）；worker `merge_scan` 分发（1 用例）；`GET /knowledge/merge-suggestions` 与 `POST .../scan` 由 `KNOWLEDGE_MERGE_SUGGESTIONS` 默认关（关闭 404），e2e 3/3；真实 PostgreSQL 17 + pgvector 0.8.0 与 Redis 8 实测契约 33 文件 / 395、全量 API 229 文件 / 2360、web 174 文件 / 1452 全绿，lint/build 通过；**剩余 T02–T03、T06–T07** |
| 2026-12-17 | W19 | 已完成 | 工作台六项交付为 M-Ed-7（T01–T10；T03/T04 复用 M-Ed-4）：布局预设四内置 + 自定义 ≤2（`workbench.layout.v1`，宽度复用既有面板状态）；迁移 `1762800001700-chapter-stage-pipeline`（`chapters.stage_updated_at`，存量按 `last_edited_at` 回填）与 `ChapterStageService`（发布只能从待定稿、撤销发布只能退回待定稿，非法 409 `ILLEGAL_STAGE_TRANSITION`，前进/回退写审计；`PATCH /chapters/:chapterId/stage` 由 `CHAPTER_STAGE_PIPELINE` 默认关，关闭态 404 且 `/meta` 保持 W21 自由赋值）；会话恢复（按作品隔离、最近 3 个作品、≤64KB、章节删除不提示，只恢复布局与滚动/光标）；底栏节奏（会话字数/专注时长/修订密度/目标进度，本地计算）；Markdown 拖入导入（本地解析预览 + `POST /works/:workId/import/markdown` 单事务，`WORKBENCH_IMPORT` 默认关；知识条目引用块依赖 M-Ed-6 暂不含）；语音输入与降级（Web Speech API，不支持时禁用并提示系统输入法）；前端六个 `workbench.*` 开关默认关；契约阶段与导入段，真实库服务 8 用例与灰度 e2e 4 用例全绿；契约 35 文件 / 410、全量 API 257 文件 / 2508、web 188 文件 / 1500 全绿，lint/build 通过，迁移 67 条；隔离库 1700 up/down/up 通过 |
| 2026-12-17 | M3c-9 | 立项 | W21 章节导航七项立项编号 M3c-9（接 M3c-8）：建档 [01 需求](./M3c-9-章节导航/01-需求澄清.md)（七项能力、D01–D09、十项范围决策与 O1–O5 开放问题）、[02 技术方案](./M3c-9-章节导航/02-技术方案.md)（迁移 `1762800001500-chapter-navigation`、契约 `chapter-navigation.ts`、`/navigation` 与 `/search` 与 `/chapters/batch` 三端点、七切片开关、与 M-Ed-5/W26/编辑器耦合点）、[03 任务规划](./M3c-9-章节导航/03-任务规划.md)（T01–T09 共 17 人日、四车道与 G1–G5 汇合点）；设计 v0.1 已评审，口径未改；本轮只补档案与索引，不新增产品代码 |
| 2026-12-17 | M3c-9 | 交付 | T01–T09 全部落地：后端聚合/检索/批量/元信息写入/联动（`apps/api/src/writing`）与契约常量、阶段枚举（`packages/contracts`），前端状态簇/三面板/搜索与 `Ctrl+G`/多选批量/卷头汇总/锚点联动/键盘拖拽（`apps/web/src/workbench`）；迁移 `1762800001500-chapter-navigation-meta` 与 `1762800001600-chapter-navigation-volume-target`；前端全量 1541/1541、契约 412；1,000 章基准聚合 P95 ≈ 50ms、检索 ≈ 36ms；后端验收 4 条 P1 已修复待复验；数据库迁移与 e2e 用例待 CI；七切片开关默认关闭 |
| 2026-12-17 | W25a | 已完成 | 剧情 §2.8–§2.10 交付为 M3c-11（T01–T08）：迁移 `1762800002100-plot-foreshadows`（伏笔主表 + append-only 事件，node/chapter SET NULL、章节标题快照；500 条硬上限、逾期按全书跨卷最大章序实时计算、只有 abandoned 可删）、`1762800002200-consistency-checks`（`consistency_runs` / `consistency_findings` / `consistency_ignore_stats`，`UNIQUE(run_id, rule_code, fingerprint)`，忽略计数不随 run 清理）；时间线只读视图（章节 id 与 position 双区间、id 优先、未定位 ≤200）；6 条一致性规则（`foreshadow_overdue` / `relation_interval_overlap` / `anchor_invalid` / `node_without_anchor` / `chapter_empty` / `link_cycle`）与 `rules` 子集灰度；前端右栏「伏笔 / 时间线 / 一致性」，一致性入口在工作台「体检」与剧情面板两处共用同一页面，节点检查器加「标记伏笔」；**三开关与 404 门禁未实现（待产品方案）**；门禁见 [M3c-11 03](./M3c-11-剧情强化P1前半程/03-验证结论.md) |
| 2026-12-17 | W25b | 已完成 | 剧情 §2.11–§2.13 交付为 M3c-10（T01–T09）：迁移 `1762800001800-plot-anchor-lifecycle`（锚点增 `invalidated_at` / `last_verified_at` / `verified_chapter_version` + `plot_anchor_events` 四动作事件，章节保存防抖 2 秒校验、节点惰性校验、段落缺失标失效不删除、同 pid 恢复自动 active、手工解除保留记录；重挂/解除/批量四端点）、`1762800001900-chapter-draft-origins`（五类来源、每段一条当前记录、接受 AI 修订/手工保存段级 diff/导入三写入点、两端点）、`1762800002000-work-backups`（`.sfwork` 含版本与锚点、逐文件 checksum、10 分钟签名下载、dry-run + 恢复到新作品、保留 3 份/30 天）；三开关 `PLOT_ANCHOR_LIFECYCLE` / `PLOT_DRAFT_TRACE` / `WORK_BACKUP` 默认关（关闭态 404），前端 `plot.anchorLifecycle` / `plot.draftTrace` / `work.backup` 默认关；全量门禁见 [M3c-10 03](./M3c-10-剧情强化P2后半程/03-任务规划.md) |
| 2026-12-17 | M3c-12 | 立项 | W26 命令面板重建立项编号 M3c-12（接 M3c-11，04 索引下一号；设计 v1.0 已确认，五项拍板见设计 §13.3）：建档 [01 需求](./M3c-12-命令面板/01-需求澄清.md)（七组切片、CMD-01–CMD-10、七条 Out of Scope、八项范围决策与 O1–O4）、[02 技术方案](./M3c-12-命令面板/02-技术方案.md)（复用 `createCommandRegistry` + `EditorCommand`、`command-bridge.tsx` 桥接、`app.*` 应用命令、章节动态项限已加载 `tree.chapters`、打开冻结上下文并校验 `chapterId`/`baseVersion`、多页签只对 active 页签生效、`palette.enabled` 默认关）、[03 任务规划](./M3c-12-命令面板/03-任务规划.md)（T01–T07 共 12.5 人日、七车道、G1–G4 汇合点、CMD 覆盖矩阵与提交门禁）；**无后端接口与迁移**，回滚为隐藏入口 + 移除键位监听；本轮只补档案与索引，不新增产品代码 |
| 2026-12-17 | M3c-12 | 交付 | 命令面板 T01–T07 全部完成（7 次中文提交，前端分支 `trae/agent-1b624bdaef75769a`，本地未推送）：`app-commands.ts` 12 条 `app.*` 与 `use-command-palette.ts` 双键唤起（`Ctrl/Cmd+K`、`Ctrl+Shift+P`）、`palette-items.ts` 归一化/打分/每组 ≤8/总计 ≤50/最近使用、`command-palette.tsx` 面板壳与 combobox/listbox/a11y、`command-bridge.tsx` 桥接（`registry.ts` 新增 `createEditorCommandRegistry()` 并让右键复用，签名与行为不变）、章节动态项限已加载 `tree.chapters` 与 `AppCommandUi` 接线、键盘/IME/焦点归还；`palette.enabled` 默认关（关闭无监听无入口）；门禁 web 181 文件 / 1528 用例、typecheck、build 全绿，`tests/e2e/m3c12-command-palette.spec.ts` 待 CI；未改 `apps/api`、`packages/contracts` 与 M-Ed-4 键位表 |
| 2026-12-17 | M3c-14 | 立项 | W22 选区 P1/P2 立项编号 M3c-14（接 M3c-13，04 索引下一号；设计 v0.1 已评审、维护人 2026-12-02 已确认）：[01 需求](./M3c-14-选区菜单P1P2/01-需求澄清.md)（产品七条口径：设定词索引合并、服务端为主缓存、最近出场沿用出场表、耗时只显示短/中/长、一致性检查接 W25a、阈值 0.6/0.7、>5000 字跳过语义与跨段）、[02 技术方案](./M3c-14-选区菜单P1P2/02-技术方案.md)（索引端点 / 30s 服务端缓存 + localStorage 兜底 / 本地纯函数分类器 / 实体联动 / 粒度注册表 / 四开关默认关）、[03 验证结论](./M3c-14-选区菜单P1P2/03-验证结论.md)（T01–T07 门禁与偏差）；W27 排在 W22 之后启动。 |
| 2026-12-20 | M-Ed-7 | 补齐 | A-5 收录口径追补（维护人定，接 2026-12-19 的引用块补齐）：`apps/api/src/writing/work-import.service.ts` 在落 `knowledge_text_citations` 的同一循环内调用 `KnowledgeRefsService.ensureRefForEntry`（`origin='citation'`），把命中的全局条目自动收录进 `knowledge_work_refs`，与 M-Ed-6 §5.1 的 reference/excerpt 自动收录一致；本作品库条目已在书架由 service 直接返回、未命中标记不收录、重复导入按 `(work_id, entry_id)` 唯一键幂等；`KnowledgeRefsService` 由 `WritingModule` providers 提供实例（只依赖 DataSource，不引入知识库整模块的 BullMQ 队列与 worker，不复制快照逻辑）；`work-import.service.test.ts` 真实库用例 3 → 5 条（新增「全局条目命中同步收录」与「重复导入只收录一次」，并在命中用例断言本作品库条目不建引用）；api tsc 通过，真实库用例由 CI 复跑；未改契约、未新增迁移与开关 |
| 2026-12-20 | M-Ed-1/2 | 签收 | 验收签收落档：README 升 v1.4，新增 §八 验收签收（交付范围、证据链、四条已知限制原样列入、§六 状态表加签收行），**带条件签收**——真实模型预发走查未做，`editor.aiMenu` / `editor.selectionBar` 按产品 2026-12-02 决定保持关闭；维护人乐洛 2026-12-20 签署「同意按上述范围与已知限制签收」；状态改「已验收（带条件）」，放量见 [灰度放量计划](../07-上线与运维/灰度放量计划-2026-12-20.md) 批次 4；材料 [签收材料 §一](../07-上线与运维/签收材料-M-Ed-1-2与M-Ed-6-2026-12-20.md) |
| 2026-12-20 | M-Ed-6 | 签收 | 验收签收落档：README 升 v1.5，§五 之后新增 §六 验收签收（**范围含 T01–T10 与 #53 导入引用自动收录**、五条已知限制），§四 变更记录加行；维护人乐洛 2026-12-20 签署「同意按上述范围与已知限制签收」；状态改「已验收」，批注层默认关、放量见灰度批次 3/4；材料 [签收材料 §二](../07-上线与运维/签收材料-M-Ed-1-2与M-Ed-6-2026-12-20.md) |
| 2026-12-19 | W20 / W19 / M3c-3 | 补齐 | 盘点 A 部分三处小件：①生成态条带 `apps/web/src/workbench/generation-strip.tsx`（进度点 + 任务名 + 已用时长 + 进度、超 5 秒「仍在生成」、失败角标展开错误、完成确认条；复用 `listAiTasks` / `subscribeTaskEvents`，无新增接口与开关；`ai-tool-labels.ts` / `ai-task-events.ts` 与生成面板共用）；②导入知识引用块 `[[kb:条目标题]]`（`apps/api/src/writing/knowledge-citation-blocks.ts` 哨兵定位 + `work-import.service.ts` 同事务落 `knowledge_text_citations`，契约补 `citation_count` / `unresolved_citations`，无新增迁移）；③知识库筛选 URL 记忆补齐（`knowledge-manager.tsx` 的 `tag` / `sort` / `time_from` / `time_to` 还原与写回）；新增 `generation-strip.test.tsx`（8）、`knowledge-citation-blocks.test.ts`（5）、`work-import.service.test.ts` +3 真实库、契约 +1、知识库管理 +2；web 全量 261 文件 / 1876 用例、契约与 web typecheck 通过，API 全量待 CI |
| 2026-12-18 | M3c-14 | 补齐 | 粒度交互缺口补齐：`apps/web/src/plot/plot-workspace.tsx` / `plot-canvas.tsx` / `plot-node-list.tsx` 节点右键菜单（`plotNode` 组：推衍起点 / 起草本章 / 查看锚点，起草走 `plotClient.createNodeDraft` → W17 T08 端点，结果只进修订集）；`editor/prosemirror-editor.tsx` + `paragraph-handle.ts` / `paragraph-handle-menu.tsx` 段落把手（点击段落组、拖动重排顶层块，复用统一命令注册表）；`workbench/chapter-export.ts` + 章节菜单导出 Markdown（既有章节读取端点本地序列化，未新增端点）；新增测试 `paragraph-handle.test.ts`（4）、`paragraph-handle-menu.test.tsx`（2）、`chapter-export.test.ts`（4）、`plot-workspace.node-menu.test.tsx`（4），`granularity.test.ts` 增 3 条；web 全量 225/1724、typecheck 通过；受 `editor.selectionGranularity` 控制，关闭时行为不变；未改 API/契约/迁移 |
| 2026-12-17 | M3c-14 | 交付 | 选区菜单 P1/P2 T01–T07 全部完成：`packages/contracts/src/selection.ts`、`apps/api/src/selection/*`（`characters/index` 与 `knowledge/index`，最近出场投影 `chapter_character_appearances`，30s 进程内缓存，阈值走 env）、`apps/web/src/editor/selection/*`（分类器/推荐/索引缓存/一次性提示）、`commands/entity.ts` 与 `commands/granularity.ts`、菜单项成本与推荐标记、章节右键一致性检查（W25a `scope=chapter`）；W20 负反馈冷却改 UTC+8；**无新增迁移**（73 条）；契约 42/453、API 272/2612、web 209/1598 全绿，lint/build 通过；边界：剧情节点右键、段落把手、章节导出未接线。 |
