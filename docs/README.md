# StoryForgeAI · 文档中心

> 版本：v5.15 · 状态：生效（2026-12-22）
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 技术栈：单一架构 —— M4（2026-11-28）后旧 Flask 链路已退场，现网为 NestJS 11 / TypeScript 5.8 / TypeORM 0.3 / React 19 / Vite 6 / Vitest / Zod 3 / ProseMirror + PostgreSQL 16 / IndexedDB WAL / BullMQ / Node.js 22 / pnpm 10 / Playwright；旧 Flask 2.x / 原生 JS IIFE SPA / JSON 文件存储仅作历史记录

## 最近变更

- v5.15（2026-12-22）**P1-12 交付：评论锚点自动 orphan**（基线 main `e4f4a25`，合并前已并入 main `57d58da`，只改 `apps/api` 与文档，新增 1 条迁移、无新增运行态开关）：① **坐标修正**——删除 `comment.service.ts` 中无调用方的 `relocateAnchor`（`flattenText` 字符偏移与评论锚点的 ProseMirror 文档位置不同坐标），新增 `apps/api/src/revision/comment-anchor.ts`：`buildDocumentTextIndex` 按 `textBetween(0, size, '\n', '\n')` 重建纯文本与每字符文档位置，`resolveCommentAnchor` 用 `original_text` + 前后文择优命中并映射回文档 `start/end`；找不到 → `orphaned`，空原文越界 → `empty_quote`。② **处理服务**——`apps/api/src/revision/comment-anchor.service.ts` 的 `CommentAnchorLifecycleService` 只读受影响章节顶层评论（回复跟随父线程）、单事务 + 行锁；`reconcileChapter` 可手工/测试调用，`scheduleChapterReconcile` 防抖 2 秒异步执行，失败只记日志、不阻塞正文保存；幂等（状态与偏移未变不写库），并发保存由每章防抖收敛。③ **触发面**——章节保存 `ChapterSaveService.save()`、接受 AI 修订/候选 `RevisionService.resolveOperation()`（`ai_set && accept` 真正写正文后）、全书替换（逐章保存，同保存链路）、章节合并删除来源章 `ChapterBatchService.merge()`（来源章评论迁到目标章后按合并正文同步重定位，不再无条件标 orphaned）。④ **迁移与留痕**——`1762800003500-comment-anchor-orphan` 给 `comment_threads` 增 `anchor_orphaned_reason`（`quote_missing` / `empty_quote` / `invalid_anchor`）与 `anchor_orphaned_at`；原文仍在保留并迁移偏移，找不到保留 `content` / `author_id` / `anchor.original_text`，不物理删除，恢复时清空原因与时间。⑤ **证据**——新增 `comment-anchor.test.ts`(5)、`comment-anchor.service.test.ts`(7)、`test/comment-anchor.e2e-spec.ts`(5，含前插偏移/删除原文/全书替换逐章/接受候选/合并删除)；`chapter-save.service.test.ts` +1、`revision.service.test.ts` +1；回归 `chapter-batch.service.test.ts`(5)、`chapter-batch.e2e-spec.ts`(3)、`annotation.e2e-spec.ts`(6)、`comment.service.test.ts`(8)、`chapter-annotation.*`(10)、`chapter-navigation.service.test.ts`(4) 全绿；`pnpm -r typecheck` / `pnpm lint` 通过（本地真实 PostgreSQL 17 + pgvector 0.8、Redis 7）。⑥ 文档：[卷 UI4](./01-产品与设计/工作台壳层-卷UI4-批注与锚定探讨.md#part-ui4-anno) 更新 §2.4 / §5.3 / §5.4 / §11 并新增 §5.6 实施注记；[收口汇总](./03-规划与路线/收口汇总-2026-12-22.md) P1-12 改判已交付。未动 `docs/04`、`docs/05`。
- v5.14（2026-12-22）**子图 D-9 策略 D（阵营切片）交付**（方案 A：复用 `characters.faction`，**零迁移**，不建 `factions` / `faction_members`；只改 `packages/contracts`、`apps/api` 与文档，无新增任务类型 / 运行态开关，不改 D29）：① **契约**——`subgraphStrategySchema` 增 `'D'`；`subgraphRequestSchema` 增可选 `faction_names`（作品域、最多 3、去空白、去重、非空、单个 ≤80，缺省 `[]`），`meta.strategy` 同步接受 `D`；② **触发与种子**——`faction_names` 非空即走 D 且显式优先于任务类型映射，种子为同作品 `characters.faction` 精确匹配任一名称的 active 角色（快照按 `name_key`、`id` 稳定排序，≤8），无匹配返回空子图 + `reasons=['no_seed']` 且 `meta.strategy='D'`；为空时 A/B/C/E 行为完全不变；③ **扩展**——`expander.ts` 对 D 只做成员诱导子图（只取成员节点与两端都在成员集内的边），不做 1 跳/2 跳、不引入跨阵营成员、不从 `tags`/描述推导阵营，`maxNodes` 截断时种子优先；④ **落点**——`seed-selector.ts` 新增 `resolveStrategy` / `FACTION_SEED_LIMIT` / `factionSeeds`，`subgraph.service.ts` 的空结果与降级路径同样如实回报实际策略；⑤ **证据**——契约 +3 例（策略枚举与 `meta.strategy='D'`、`faction_names` ≤3 / 去重 / 非法值）、`seed-selector.test.ts` +6、`expander.test.ts` +5、`subgraph.service.test.ts` +5（真实 PostgreSQL：正常路径 / 空 `faction_names` 不触发 / 无匹配 / 跨作品与归档隔离 / `maxNodes` 截断）、`subgraph-preview.e2e-spec.ts` +4（D 正常、空 names 回归、`no_seed`、超限 422）；subgraph 单测 105 例、preview e2e 12 例、injection e2e 3 例、contracts 537 例全绿；⑥ **文档**——[卷 S2](./01-产品与设计/子图图谱-卷S2-注入流水线.md) 升 **v1.3**（策略选择显式分支、§3.0 阵营切片伪代码、`meta.strategy` 枚举、策略对照表）、[接口契约](./02-技术与架构/接口契约.md) 升 **v1.3.15**（新增 §3.7 子图预览与策略 D 字段）、盘点 D-9 行改「D 已交付」；未动 `docs/04`、`docs/05`，前端阵营选择入口不在本批。
- v5.13（2026-12-22）**P1-10 前端切换图事件 SSE 订阅（轮询保留为降级兜底）**（基线 main `1ab1f83`，合并前已并入 main `ad17f8e`，只改 `apps/web` 与文档，无契约/迁移/后端改动）：① **传输层**——新增 `apps/web/src/character/character-sse.ts`：`GET /api/v1/works/:workId/character-views/:viewId/events`，`withCredentials`，注册 `node_upsert` / `node_remove` / `edge_upsert` / `edge_rebuild` / `alias_change` / `snapshot` / `resync` 具名帧，按 `packages/contracts/src/character-graph.ts` 校验并归一为现有 `GraphChangeEvent`；`characterGraphEventsUrl` 在 `lastSeq > 0` 时附 `since_seq`。② **生命周期**——`character-workspace.tsx` 进入版图/切视图建连、离开/切走关闭；切视图重置游标与待合并队列，单实例只保留一个 `EventSource`，重连前先 `close()` 避免重复订阅；`online` / `visibilitychange` 恢复时关闭旧连接并用最后 `seq` 重连补齐（EventSource 自动重连仍带 `Last-Event-ID`）。③ **事件处理**——按 `seq` 去重（重放/重复帧丢弃），领域帧按序归一后 60ms 合并为一次 `GET board` + `mergeBoardSnapshot`（签名短路 + 按 id 增量合并，未变化对象保留引用、坐标不重排）；`snapshot` / `resync` 推进游标并重拉 board（不 `reload` 视图列表），`resync` 清空待合并队列；ego 聚焦、标签过滤、边聚合在合并后的同一 board 上重算，AI 建图完成仍走增量刷新，不整页刷新。④ **降级与恢复**——连续 2 次连接失败关闭 SSE 并回落 30s 轮询（UI 提示“实时推送暂不可用，已自动切换为轮询同步”），轮询期间每 30s 探测 SSE，`onopen` 后自动切回并停止轮询；无 `EventSource` 环境直接轮询。⑤ **文档**——[卷 S4 §五](./01-产品与设计/子图图谱-卷S4-可视化与布局探索.md#s4-impl-note) 前端段落、[角色版图事件订阅说明](./02-技术与架构/角色版图事件订阅说明.md) 升 **v1.1** 并新增 §6 前端实现注记、[盘点 P1-10](../未完成功能盘点报告-2026-12-21.md) 改判前后端闭环；未动 `docs/04`、`docs/05`。证据：`character-sse.test.ts` 4 例（地址/解析/归一/订阅状态）、`character-workspace-realtime.test.tsx` 12 例（SSE 帧应用、`since_seq` 重连、`resync` 重拉、去重合并、失败回落轮询与恢复、切视图/卸载关闭）；web 全量 281 文件 / 2127 例、typecheck / lint / build 全绿。
- v5.12（2026-12-22）**P1 分层软召回 A–E 落到检索服务**（只改 `apps/api` / `packages/contracts` 与文档，无迁移、无新增表）：① **契约**——新增 `packages/contracts/src/knowledge-recall.ts`：五档常量（A 40 / B 20 / C 15 / D 20 / E 10）、默认参数（`maxCandidates` 80 / `workTagLimit` 40 / `preferWorkRatio` 0.7 / `includeGlobal` true / B 30 天 / E 14 天）、可引用词表（可引用 / 核心设定 / citable / keysetting）、命中原因码与文案、分数模型（层基础分 A0.80 > C0.65 > B0.50 > D0.40 > E0.25 + 标签命中每个 0.05 最多 3 + 近 7 天 0.05），以及 `mergeRecallRows` / `selectRecallCandidates` / `summarizeRecallTiers` 等纯函数（同 id 多层取最小档、work 保底配额）。② **检索服务**——新增 `apps/api/src/knowledge/knowledge-recall.service.ts`：一条 SQL `UNION ALL` 表达 A–E（各档独立 `ORDER BY updated_at DESC, id` + `LIMIT`，标签命中 / 可引用各一次 CTE 聚合，单次调用 1 条 SQL，无 N+1），纯只读、作者隔离、作品边界（work pool = 本人本作品私有 ∪ 本作品 refs；global pool = 本人 `library_scope='global'` 且 `visibility='global'`；角色类条目排除）。③ **ContextPort 接入**——`knowledge-context.service.ts#collectReferenceBlocks` 开关开启时改为「置顶（pin）+ A–E（retrieve）」两段取数，`reference_blocks` 排序把层分数经 `planKnowledgeInjection` 的 `priority` 表达（手动来源仍优先）；无 `query_text` 且无标签时不跑 A–E（只取置顶，不制造噪声）；超时 / 异常仍 fail-open 进 `meta.partial_errors`。④ **开关与参数**——新增 `KNOWLEDGE_RECALL_LAYERED`（`RUNTIME_FLAG_BINDINGS` service-only，默认 **false**，按作者 / 作品灰度，吊销 + reload 即回退）与 `KNOWLEDGE_RECALL_MAX_CANDIDATES` / `_WORK_TAG_LIMIT` / `_PREFER_WORK_RATIO` / `_INCLUDE_GLOBAL`（默认即卷 F 值）。⑤ **证据**——契约 `knowledge-recall.test.ts`（16）、服务 `knowledge-recall.service.test.ts`（18：五档 / 30·14 天阈值边界 / 空结果 / 作者隔离 / 作品边界 / refs / scope / 排除 / workTagLimit / maxCandidates / 单条 SQL / 并发一致 / 软删）、映射 `knowledge-context.service.test.ts`（+5）与 `knowledge-injection.test.ts`（+1）；contracts 全量 526 通过。⑥ **文档**——[卷 F](./01-产品与设计/知识库-卷F-工作台智能推荐.md) 升 **v1.1**（§四·三 实现注记）、[接口契约](./02-技术与架构/接口契约.md) 升 **v1.3.14**（§5.7.1 注记 ④，请求/响应字段不变）、[ContextPort](./01-产品与设计/ContextPort服务端自调机制.md) 升 **v1.5**（§12.6）、盘点升 **v1.23**、排查报告补 P2-23 回写。未改推荐端点取数（`loadPoolCandidates` 仍按 `updated_at` 取满）、未动 `docs/04`、`docs/05`。
- v5.11（2026-12-22）**P1-10 后端交付：角色版图 `GraphChangeEvent` 发布端 + 图 SSE diff 推送**（基线 main `e3c84f0`，PR #117，只改 `packages/contracts`、`apps/api` 与文档，无迁移、无新增运行态开关）：① **契约**——`packages/contracts/src/character-graph.ts` 新增 `GraphChangeEvent`（`node_upsert` / `node_remove` / `edge_upsert` / `edge_rebuild` / `alias_change`，传输层另加 `snapshot` / `resync`）与 `event_id` / `seq` / `work_id` / `view_id` / `payload` / `at`、`since_seq` 查询 schema，事件类型与前端 `character-realtime.ts` 归一字段逐字一致；② **发布端**——`apps/api/src/character/character-graph.events.ts` 采用 Redis Stream（每作品 `character-graph:events:<workId>`，`MAXLEN ~ 512` + 7 天 TTL；`character-graph:seq:<workId>` 以 `INCR` 分配作品内单调 `seq`）而非 pub/sub：断线期间事件可重放且无需新增事件表（优先无表方案，未改已有迁移）；发布点覆盖角色创建/更新/归档/恢复/合并、关系（含时序）创建/更新/删除、关系类型增删改、AI 建图落库，只发受影响作品；无版图可见变更（如只改 `personality`）与重复创建/归档不推；Redis 不可达降级为进程内广播 + 有界环形缓冲，写入不受影响（跨实例实时性需恢复 Redis）；③ **图 SSE**——`GET /api/v1/works/:workId/character-views/:viewId/events`（`SessionGuard`，跨作者/跨作品 404），帧口径 `event:` / `id: <seq>` / `data:` + 15s 心跳；`Last-Event-ID` 与 `since_seq` 取较大值重放，游标早于保留窗口回 `resync`（客户端重拉 board）；先订阅后重放、按 `seq` 升序去重；④ **前端**——`character-realtime.ts` 的签名短路/增量合并与 30s 轮询、`online`/`visibilitychange` 补齐保留为兜底，SSE 接入说明见新增[角色版图事件订阅说明](./02-技术与架构/角色版图事件订阅说明.md)；⑤ **文档**——[接口契约 §3.6](./02-技术与架构/接口契约.md)、[卷 S4 §五](./01-产品与设计/子图图谱-卷S4-可视化与布局探索.md#s4-impl-note)、[盘点 P1-10](../未完成功能盘点报告-2026-12-21.md) 同步回写，未动 `docs/04`、`docs/05`。证据：`character-graph.test.ts` 9 例、`character-graph.events.test.ts` 11 例、`character-graph.sse.test.ts` 8 例；contracts 全量 48 文件 / 519 例、API 全量 326 文件 / 3146 例全绿（真实 PostgreSQL 16 + pgvector + Redis 7）。
- v5.10（2026-12-22）**P1 前端两项：角色版图实时更新三件套 + 知识库密度/粘性头状态机**（基线 main `e4f4a25`，只改 `apps/web` 与文档，无后端契约/迁移）：① 实时更新——新增 `apps/web/src/character/character-realtime.ts`：以版图稳定签名判断变更（签名一致即短路，重复事件幂等），按 id 增量合并节点/边/关系类型/布局（未变化对象保留引用），差异收敛为 `GraphChangeEvent`（`node_upsert`/`node_remove`/`edge_upsert`/`edge_rebuild`/`alias_change`）；`character-workspace.tsx` 复用既有 `GET /character-views/:viewId/board` 做 30s 轮询兜底，`online` 与 `visibilitychange` 恢复时立即补齐，同步令牌保证并发响应只取最新，离线/失败只提示不改图；AI 建图完成改走增量刷新（不重拉视图列表、不整页刷新）；ego 聚焦、标签过滤、边聚合在合并后的同一 board 上重算，组合口径不变。**缺口**：`apps/api` 尚无 `GraphChangeEvent` 发布端与图 SSE 端点，推送通道当前为前端轮询兜底（见卷 S2 §6.3 / 卷 S4 §五）。② 粘性头——新增 `apps/web/src/knowledge/knowledge-sticky-header.ts`：`scrollTop > 48` 进入压缩、`< 8` 回到展开（8–48 迟滞区间保持，避免抖动），`knowledge-manager.tsx` 详情头压缩为 48px 单行且不越出右栏，切换条目回顶部并恢复展开，编辑标题时强制展开；密度控件升级 `role=radiogroup` + `role=radio` + `aria-checked`。证据：`character-realtime.test.ts`、`character-workspace-realtime.test.tsx`、`character-workspace.test.tsx`、`knowledge-sticky-header.test.ts`、`knowledge-manager.test.tsx`；web 全量 280 文件 / 2116 用例通过。
- v5.09（2026-12-22）**P0-3 交付：章节生成接入 ContextPort + 作者级 429 限流**（基线 main `288684b`，只改 `apps/api` 与文档，无迁移、无新增运行态开关）：① **章节生成接入**——`apps/api/src/ai/ai-task.processor.ts#resolveKnowledgeInjection` 不再调 `KnowledgeInjectionService.resolveForGeneration`，改为进程内调 `KnowledgeContextService.resolveForGeneration`（新增生成侧入口，关闭态直接返回 `null`、失败 fail-open），`resolveContextForGeneration` 按 `extra_entry_ids`（= `input_summary.entry_ids`）、`max_entries=8` / `max_chars=4000`（沿用旧注入上限）、`include_subgraph=false`（子图仍用任务创建时快照，§7.2 不重复构建）组装；`apps/api/src/knowledge/knowledge-context-prompt.ts` 把 `subgraph_block` → `subgraphPromptBlock`、`reference_blocks` → 【参考素材】（标题/行格式/顺序与旧注入逐字一致）、`setting_cards` → 【设定速览】追加段，空块一律空串，`meta.partial_errors` 只记日志不进提示；结果仍回写 `input_summary.knowledge_injection` 兼容快照（`refs` / `total_chars` / `dropped_entry_ids`），`succeeded` 事件 meta 口径不变。② **作者级 429**——`apps/api/src/knowledge/knowledge-context-rate-limit.ts` 复用选区块 Redis 固定窗口设施（INCR + 首次 EXPIRE，150ms 超时、不自动重连），key 按作者 `knowledge-context:rate:<authorId>`，默认 **30 次/分钟**、`KNOWLEDGE_CONTEXT_RATE_LIMIT_PER_MINUTE` 可调、**`0` 关闭**；超限 429 envelope `RATE_LIMITED` + `details.subcode=KNOWLEDGE_CONTEXT_RATE_LIMITED` + `retry_after_seconds` / `max` / `window_seconds`，控制器补 `Retry-After` 头；判定在 `assemble` 首行（先限流后取数），Redis 不可达降级放行；`KNOWLEDGE_INJECTION=false` 路径不进入 ContextPort，零查询、零配额消耗。③ **装配**——`AiTaskModule` 导入 `KnowledgeModule`（无反向依赖），`KnowledgeContextService` 改 `useFactory` 显式装配子图端口 + 限流客户端并 `exports`。④ **证据**：新增 `knowledge-context-prompt.test.ts`(7) / `knowledge-context-rate-limit.test.ts`(7) / `knowledge-context.service.test.ts`(7) / `ai-task.processor.test.ts` +4（共 20）/ `test/knowledge-context-generation.e2e-spec.ts`(3)；回归 `test/knowledge-context.e2e-spec.ts`(9)、`test/ai-task.e2e-spec.ts`(10)、`test/selection-task.e2e-spec.ts`(13)、`knowledge-agent-job.executor.test.ts`(14)、`knowledge-injection.test.ts`(14) 全绿；`pnpm -r typecheck` / `pnpm lint` 通过（本地真实 PostgreSQL 17 + pgvector 0.8、Redis 7 起本地服务跑相关子集）。⑤ 文档：[ContextPort](./01-产品与设计/ContextPort服务端自调机制.md) 升 **v1.4** 并新增 §十二「章节生成接入」实施记录；[接口契约](./02-技术与架构/接口契约.md) §5.7.1 补实现注记；[未完成功能盘点](./03-规划与路线/未完成功能盘点-2026-12-18.md) 升 **v1.22**，§九 P0-3 改判「已交付」（只追加事实）。不改 `AI_MODEL_PROVIDER` 装配与 provider 行为，未动 `docs/04`、`docs/05`。
- v5.08（2026-12-22）**阶段收口汇总（docs-only）**：① 新增 [阶段收口汇总（2026-12-22）](./03-规划与路线/收口汇总-2026-12-22.md) —— 以 `git fetch origin --prune` 后的 main `f08d3bc`（`#112` 合并提交，2026-12-22 04:35 +08，与上次已知基线同点、未前进）为基线，记录：基线、分支保护 6 项必需检查（`静态质量门禁` / `单元测试` / `单元与 API E2E (1)–(4)`）与最近一次全绿 run `50893221506`；本轮 27 个 PR 按功能链分组（知识库挂载 Agent 步 1–4：`#75`/`#79`–`#83`/`#88`/`#91`；拍板落地：D-1 `#89`/`#90`/`#93`、D-2 `#95`、D-3 `#103`/`#106`、D-4 `#107`/`#109`、D-5 `#100`、D-6 `#110`/`#112`、D-8 `#111`、D-9 `#97`/`#102`、D-11 `#98`；P1 断链 `#99`/`#104`；角色提升入口 `#94`；med2 稳定化 `#105`），逐条给合并提交；九项拍板结论与代码 / 文档落点；能力状态（已交付 / 默认关 / 需灰度或真机）；质量现状（web 277 文件 2094 例、API 320 文件 3099 例、contracts 510 例为最后回执，`3493d29..f08d3bc` 对 `apps/api`、`packages/contracts` 零改动故仍成立；TS-01–TS-06 与 `annotation-gutter` P95 门禁抖动）；未完成清单（P0-3 章节生成仍走 `KnowledgeInjectionService` 且无作者级 429、P1 五项、真机暂停项、两篇旧栈文档）；风险与上线前检查（迁移末端 `1762800003400`、默认关开关灰度前置、自动同步干扰）；下一步建议（冻结基线打 tag、P0-3 单独立项、真机项按原检查单恢复）。② [未完成功能盘点](./03-规划与路线/未完成功能盘点-2026-12-18.md) 升 **v1.21**，新增 §九「阶段收口最终状态（2026-12-22）」，只追加收口口径、不改写 §一–§八 历史结论。本轮只改 `docs/`，未改 `apps/`、`packages/`、迁移与契约，未触碰 `docs/04`、`docs/05`。

> 更早记录（v2.2–v5.07，218 条）见 [文档中心变更记录](./README-变更记录-v2.2-v5.07.md)。

---

## 一、快速导航

| 分类 | 文档 | 说明 |
| --- | --- | --- |
| **产品与设计** | [项目概述](./01-产品与设计/项目概述.md) | 产品定位、目标用户、功能清单、部署与安全边界 |
| | [需求规格说明书](./01-产品与设计/需求规格说明书.md) | 改造为专业小说AI写作软件的需求规格（P1 交付物） |
| | [功能边界定义](./01-产品与设计/功能边界定义.md) | 角色 Agent 禁止/允许/条件触发三类边界规则 |
| | [验收标准](./01-产品与设计/验收标准.md) | 28 条可量化验收指标 + 判定方法 |
| | [写作工作台设计索引](./01-产品与设计/写作工作台设计索引.md) | 工作台（编辑器 / 章节导航 / 多窗口 / 节点段落关联）的方案与方向台账，含状态与未决问题 |
| | [剧情强化方向](./01-产品与设计/剧情强化方向.md) | 剧情树与推衍的强化方向、切片与度量（分支与版本、角色接入、正文锚点、伏笔与时间线、钩子与信息差） |
| | [知识库强化方向](./01-产品与设计/知识库强化方向.md) | 知识库的生成前供给、标签治理、引用账本与条目生命周期（六方向、切片与度量） |
| | [知识库强化设计](./01-产品与设计/知识库强化设计.md) | 知识库 P0 三项的设计：标签作者级迁移与自动打标、手动注入包、引用账本，含 T01–T14 与迁移 dry-run |
| | [章末钩子台账设计](./01-产品与设计/章末钩子台账设计.md) | 章节级钩子台账：类型、强度、状态、回收章节、节奏体检与接口设计 |
| | [读者信息差地图设计](./01-产品与设计/读者信息差地图设计.md) | 事实登记、读者与角色知情事件、章节矩阵、越界体检与接口设计 |
| | [因果链体检设计](./01-产品与设计/因果链体检设计.md) | 连线因果类型、节点因果角色、五条体检规则、画布与导出设计 |
| | [角色弧光绑定设计](./01-产品与设计/角色弧光绑定设计.md) | 主弧光与阶段、成长事件绑定、节点反查、五项体检与导入导出 |
| | [节拍表落树设计](./01-产品与设计/节拍表落树设计.md) | 从 `plot_template` 的节拍生成分支或空树：预览、提交、丢弃与来源追溯 |
| | [读者反馈闭环设计](./01-产品与设计/读者反馈闭环设计.md) | 反馈条目关联章节区间、按章汇总追读与情绪、洞察与节点反查 |
| | [功能常量与设置面板设计](./01-产品与设计/功能常量与设置面板设计.md) | 92 处常量排查、65 个设置项（7 基础 + 26 高级 + 32 锁定）、第二轮补漏与 12 项保留代码清单、注解规范与面板设计（已交付，T01–T08，2026-12-16） |
| | [角色与 Agent 强化方向](./01-产品与设计/角色与Agent强化方向.md) | 从角色档案到 Agent 消费的强化方向（压缩卡、记忆载体、双层档案来源、同场编排） |
| | [剧情强化设计（P1/P2）](./01-产品与设计/剧情强化设计-P1P2.md) | 分叉推衍、增量建树、树可观测性、节点到正文四项设计 |
| | [剧情强化设计（§2.8–§2.13）](./01-产品与设计/剧情强化设计-2.8至2.13.md) | 伏笔台账、时间线视图、一致性检查、锚点后半程、草稿可追溯、备份六项设计（已交付，M3c-11 / M3c-10，T01–T09，2026-12-17） |
| | [命令面板重建设计](./01-产品与设计/命令面板重建设计.md) | 应用命令 + 编辑器命令 bridge、章节动态项、搜索、a11y 与 D12 验收（已交付，M3c-12，T01–T07，2026-12-17） |
| | [正文多类型批注与长期锚定探讨](./01-产品与设计/正文多类型批注与长期锚定探讨.md) | 正文批注的统一读模型与呈现层、分域存储边界、锚点生命周期、剧情节点与知识库引用（已交付，M-Ed-6，T01–T10，2026-12-17） |
| | [知识库强化设计（P1/P2）](./01-产品与设计/知识库强化设计-P1P2.md) | 条目生命周期、`preview/flags`、作品私有条目三项设计 |
| | [工作台强化设计](./01-产品与设计/工作台强化设计.md) | 布局预设、选区三面联动、章节阶段、会话恢复、节奏反馈、输入通道六项设计 |
| | [右侧面板强化设计](./01-产品与设计/右侧面板强化设计.md) | 面板身份、负反馈、角色上下文、生成态折叠、待处理聚合、空间协议、键盘七项设计 |
| | [章节导航强化设计](./01-产品与设计/章节导航强化设计.md) | 健康度、左栏页签、搜索、批量、元信息、跨模块联动、键盘七项设计 |
| | [选区菜单强化设计（P1/P2）](./01-产品与设计/选区菜单强化设计-P1P2.md) | 语义化、实体联动、粒度扩展、可发现性四项设计 |
| | [正文编辑器 W1–W4 产品方案与交互设计](./01-产品与设计/写作工作台正文编辑器W1-W4产品方案与交互设计.md) | 5a 章内大纲、5b 查找替换、E1 粘贴、5c 章内一致性、6a–6g 的范围、优先级、交互与编辑器衔接点（待评审） |
| **技术与架构** | [开发规范](./02-技术与架构/开发规范/README.md) | 多分册：后端/前端/Git/安全/依赖 硬约束（含 AI 协作协议与文档同步） |
| | [技术栈](./02-技术与架构/技术栈.md) | 现行单栈技术总表（NestJS 11 / React 19 / PostgreSQL 16 + pgvector / Redis 7 + BullMQ）、模块明细与 ADR 摘要；Flask 口径已收为历史附录 |
| | [目录结构](./02-技术与架构/目录结构.md) | 现行 pnpm workspace 目录树（apps/packages/infra/scripts/tests）、模块职责、数据流、版本控制建议；Flask 目录已收为历史附录 |
| | [总体架构方案](./02-技术与架构/总体架构方案.md) | 现行总体架构：模块边界、数据模型与迁移策略、契约策略、AI 链路与队列编排、降级与灰度、部署与上线形态 |
| | [AI 任务与修订数据模型基线](./02-技术与架构/AI任务与修订数据模型基线.md) | `ai_tasks` / `ai_task_events` / `revision_sets` 合并后的现行结构与扩展约定 |
| | [AI 模型接入](./02-技术与架构/AI模型接入.md) | 章节 / 剧情真实 Provider 装配、提示词、超时重试与错误映射、环境变量与 FreeCN LLM Router 示例 |
| | [知识库模块拆分说明](./02-技术与架构/知识库模块拆分说明.md) | 知识库模块（F5）独立为与小说创作同级的模块：目录/依赖/路由/导航/测试 |
| | [角色档案双层模型与身份映射技术方案](./02-技术与架构/角色档案双层模型与身份映射技术方案.md) | RA-0：链接实例 + 显式覆盖、`work_id + character_id` 身份键、legacy `role_id` 回填与影响面 |
| | [角色档案双层模型与身份映射任务规划](./02-技术与架构/角色档案双层模型与身份映射任务规划.md) | RA-0：T01–T08、G0–G4 门禁、测试矩阵与回滚顺序（粗估 21.5 人日） |
| | [角色人设压缩卡技术方案](./02-技术与架构/角色人设压缩卡技术方案.md) | RA-1：确定性模板、版本化卡片表、懒重建与 M3c-4/子图注入接入（粗估 20 人日） |
| | [角色人设压缩卡任务规划](./02-技术与架构/角色人设压缩卡任务规划.md) | RA-1：T01–T08、G0–G4a/b/c 门禁、测试矩阵与回滚（20 人日） |
| | [功能常量与设置面板技术方案](./02-技术与架构/功能常量与设置面板技术方案.md) | 65 项注册表、`site_config.feature_settings`、GET/PUT/DELETE 与基础 7 项 P0 接入（19 人日） |
| | [功能常量与设置面板任务规划](./02-技术与架构/功能常量与设置面板任务规划.md) | W28：T01–T08、G0–G5 门禁、FS-1–FS-7、19 人日与回滚（已交付，2026-12-16） |
| | [角色记忆载体技术方案](./02-技术与架构/角色记忆载体技术方案.md) | RA-2：append-only 记忆事件、结构化检索、摘要与注入预算（已交付，T01–T08 完成） |
| | [角色记忆载体任务规划](./02-技术与架构/角色记忆载体任务规划.md) | RA-2：T01–T08、G0–G4 门禁、测试矩阵（约 14 人日，已交付） |
| | [角色强化设计（RA-3 至 RA-5）](./02-技术与架构/角色强化设计-RA-3至RA-5.md) | 双层来源与绑定、提升与关系时序、2 人同场编排（已交付，T01–T11 完成） |
| | [角色强化设计任务规划（RA-3 至 RA-5）](./02-技术与架构/角色强化设计-RA-3至RA-5-任务规划.md) | RA-3/4/5：T01–T11、G0–G6 门禁、三开关独立回滚与测试矩阵（已交付，G0–G6 全过） |
| | [正文编辑器 W1–W4 技术方案与实现说明](./02-技术与架构/写作工作台正文编辑器W1-W4技术方案.md) | 5a/5b/E1/5c/6a–6g 的代码落点、开关矩阵、实现口径、AC 对照、后端缺口与后续项（v1.2：5c 已读服务端结果，2026-12-20） |
| | [W1–W4 后端缺口契约口径方案](./02-技术与架构/W1-W4后端缺口契约口径方案.md) | 五处后端缺口的现状证据、选项与推荐、兼容/迁移/回滚/工作量；**已拍板（2026-12-20，全部按推荐）**：#1–#3 落地，#4 批量替换端点、#5 位置云同步不做 |
| | [运行态开关治理技术方案](./02-技术与架构/运行态开关治理技术方案.md) | **v1.4 已拍板（2026-12-20）**：拆「开关不热更新」——机制 B（`runtime_flags` + 审计表 + 5s TTL + reload）、敏感开关禁 global 且 24h 到期；D1 多实例/D2 作品百分比/D4 合并设置均不做；§11.7 批次 2 只读开关、§11.11 批次 3 写路径开关、§11.14 批次 4 真实模型/敏感开关的逐项进度与证据 |
| **规划与路线** | [小说AI写作软件改造实施路线图](./03-规划与路线/小说AI写作软件改造实施路线图.md) | M0–M5 里程碑改造路线图（新 TS Monorepo 目标架构 + 旧创作工具叠加） |
| | [架构设计到上线总体实施路线图](./03-规划与路线/架构设计到上线-总体实施路线图.md) | 阶段 A 架构设计 / B 核心功能 / C 上线发布的划分、里程碑映射（含 M6 上线发布、B1 核验、W14/W15 交付、M3c-8 立项）、上线门禁与原型依赖 |
| | [项目现状盘点](./03-规划与路线/项目现状盘点-2026-11-19.md) | 项目现状快照（2026-11-19）：里程碑进度、功能档案、技术栈、CI、测试基线、进行中工作 |
| | [未开始任务实施顺序](./03-规划与路线/未开始任务实施顺序-2026-11-29.md) | W9–W30 交付收口台账：全部已交付、剩余 0 人日（v4.22，2026-12-18） |
| | [文档盘点：未评审、未设计与未规划](./03-规划与路线/文档盘点-2026-12-01.md) | 2026-12-03 v1.18：M5 02/03 已出（40 人日，W9），缺规划文档归零；总量 464.0、关键路径 80.5；明细见 §11.13 |
| | [分支功能留存盘点（M3c-6 六车道与 W28）](./03-规划与路线/分支功能留存盘点-2026-12-16.md) | 2026-12-16 v1.2：11 个远程分支 + 15 个 PR 的文件级核对，四类清单（已有 / 其他分支有主干无 / 缺失 / 仅有文档记录）与重做范围结论；`--unshallow` 后实测 main 为祖先、当前分支领先 20 个提交 |
| | [未完成功能盘点（2026-12-18）](./03-规划与路线/未完成功能盘点-2026-12-18.md) | 2026-12-22 v1.21：只读盘点，核对「文档说的状态」与「代码/配置的实际状态」，覆盖 W1–W28、M3c 与 M6 的未完成项与口径偏差；A/B/C/D/E 组随交付持续回写；§八 七项产品决策拍板记录，§九 阶段收口最终状态（基线 main `f08d3bc`：A 组仅余 A-6、B-6 步 1–4 全交付、C/D 组判定不变、P0-3 与 P1 五项未闭环） |
| | [阶段收口汇总（2026-12-22）](./03-规划与路线/收口汇总-2026-12-22.md) | v1.0：以 main `f08d3bc` 为基线的阶段收口——CI 必需检查与最近全绿、本轮 27 个 PR 的合并提交（知识库挂载 Agent 步 1–4 / 九项拍板 / P1 断链 / 角色提升入口 / med2 稳定化）、能力状态、质量现状、未完成清单（P0-3、P1、真机暂停项、旧栈两篇）、风险与上线前检查、下一步建议 |
| | [功能文档落实排查（2026-12-20）](./03-规划与路线/功能文档落实排查-2026-12-20.md) | 2026-12-20：只读审计，逐篇覆盖 `docs/01-产品与设计` 100 篇（已落实 31 / 部分落实 39 / 未落实 1 / 文档已过时 4 / 非功能 25），297 条证据带 `path:line`；含 P0–P2 优先级清单、过时口径清单与 11 项维护人决策点 |
| **上线与运维** | [环境与依赖部署手册](./07-上线与运维/环境与依赖部署手册.md) | 软件环境、依赖清单、部署步骤、故障排查与验收标准 |
| | [数据库迁移记录](./07-上线与运维/数据库迁移记录.md) | 25 条迁移清单、知识库迁移 up/down 详解、回滚流程与验证记录 |
| | [RA-3 至 RA-5 回滚演练记录](./07-上线与运维/RA-3至RA-5-回滚演练记录.md) | 三个开关逐个关闭的行为验证、数据保留、性能基准与 G6 结论 |
| | [灰度放量计划（2026-12-20）](./07-上线与运维/灰度放量计划-2026-12-20.md) | **v1.1 维护人已确认**：五批放量顺序（观测前置 → 纯前端 → 只读后端 → 写路径 → 真实模型）、每批前置/指标阈值/回滚时窗/验收、9 组暂不放量清单；v1.1 批次 4 补入 `PLOT_HOOKS` / `PLOT_INFO_GAP`（19 → 21 项，依据同「依赖模型/启发式 + 缺准确率观测」）；只定计划不执行 |
| | [签收材料（M-Ed-1/2 与 M-Ed-6）](./07-上线与运维/签收材料-M-Ed-1-2与M-Ed-6-2026-12-20.md) | v1.0：两份档案的交付范围、证据链、已知限制与签署栏（已按此落档至 04 档案） |
| **功能交付档案** | [档案索引](./04-功能交付档案/README.md) | F1-F12 + M2/M3a/M3b/M3c-1…M3c-14/M4/M5/M6/M-Ed-1/2/3/4/5/6/7/M-Rec-1 功能档案（需求/方案/任务/实施/验证）入口 |
| | [F1 资源拉取与批量导入](./04-功能交付档案/F1-资源拉取与批量导入/01-需求澄清.md) | 拉取 Coze 资源并批量导入作品 |
| | [F2 作品管理与访问码控制](./04-功能交付档案/F2-作品管理与访问码控制/01-需求澄清.md) | 作品 CRUD、脱敏、访问码鉴权 |
| | [F3 在线体验](./04-功能交付档案/F3-在线体验/01-需求澄清.md) | 三种交互模式 + SSE 流式代理 |
| | [F4 站点设置](./04-功能交付档案/F4-站点设置/01-需求澄清.md) | 站点配置、主题切换、LLM 配置 |
| | [F5 知识库管理](./04-功能交付档案/F5-知识库管理/01-需求澄清.md) | 多类型资料录入、结构化拆分、知识关联 |
| | [F6 剧情推衍聊天室](./04-功能交付档案/F6-剧情推衍聊天室/01-需求澄清.md) | 剧情基础配置、角色拉入、步骤化推衍、随机事件、多线程、一步一断 |
| | [F7 剧情树](./04-功能交付档案/F7-剧情树/01-需求澄清.md) | 两种生成模式、节点可视化操作、多类型关联、聊天室联动、推衍回写 |
| | [F11 多平台 Agent 协同](./04-功能交付档案/F11-多平台Agent协同/01-需求澄清.md) | Flowise + FastGPT + n8n 单角色闭环、逐字段撤销、归档与 Coze 回退 |
| | [M4 迁移切换](./04-功能交付档案/M4-迁移切换/README.md) | 唯一写入方切换：旧端点迁移、数据映射与校验、cutover、旧代码归零 |
| | [M5 发布加固](./04-功能交付档案/M5-发布加固/README.md) | 兼容、性能、无障碍、安全、备份恢复与回滚（已交付，T01–T10，2026-12-16；Edge/Safari 与 WAL RPO 待 CI/预发） |
| | [M6 上线发布](./04-功能交付档案/M6-上线发布/README.md) | 发布形态落地（单机 Compose/独立迁移 job/短暂停机）、预发验收与真实模型灰度、cutover、观察期与五级回滚（物料备齐、未上真机，2026-12-17；B1 已交付，04–07 物料已备；O3–O6/Edge/Safari/官方浏览器/Docker build 与 compose 冒烟/域名 TLS 待真机/预发） |
| | [M-Ed-1/2 选区菜单与 AI 内联](./04-功能交付档案/M-Ed-1-2-选区菜单与AI内联/README.md) | 正文选区右键菜单、AI 内联改写与续写、契约与迁移清单（已实现，待验收，评审已确认） |
| | [M3c-4 剧情增强](./04-功能交付档案/M3c-4-剧情增强/01-需求澄清.md) | 剧情分支与版本、推衍角色接入、正文锚点（已交付：T01~T17，D1–D26 通过，评审与复审已闭环） |
| | [M3c-5 知识库增强](./04-功能交付档案/M3c-5-知识库增强/README.md) | 标签治理与自动打标、生成前供给、引用账本（已交付，T01–T15，2026-12-08） |
| | [M3c-6 剧情增强二期](./04-功能交付档案/M3c-6-剧情增强二期/README.md) | 章末钩子、读者信息差、因果链、角色弧光、节拍表、读者反馈六项合并（已交付，T01–T25，2026-12-16；六开关默认关闭） |
| | [M3c-7 子图注入](./04-功能交付档案/M3c-7-子图注入/README.md) | 子图抽取、标签加权、预算降级与生成上下文注入（✅ 已交付 T01–T10；开关 `AI_SUBGRAPH_INJECTION` 默认关闭，按作者灰度） |
| | [M3c-8 剧情强化P1P2](./04-功能交付档案/M3c-8-剧情强化P1P2/README.md) | 分叉推衍、增量建树与差异合并、树可观测性、节点到正文（✅ 已交付 T01–T09；四开关默认关闭） |
| | [M3c-9 章节导航](./04-功能交付档案/M3c-9-章节导航/README.md) | 章节健康度、左栏三面板、树内搜索与跳章、批量与结构操作、字数/目标元信息、剧情与知识联动、键盘与拖拽（已完成，W21，T01–T09；4 条 P1 待复验，DB/e2e 待 CI；七切片开关默认关闭） |
| [M3c-10 剧情强化P2后半程](./04-功能交付档案/M3c-10-剧情强化P2后半程/README.md) | 锚点后半程、草稿可追溯、作品备份（已交付，W25b，T01–T09，2026-12-17；三开关默认关闭） |
| [M3c-11 剧情强化P1前半程](./04-功能交付档案/M3c-11-剧情强化P1前半程/README.md) | 伏笔台账、时间线视图、一致性检查（已交付，W25a，T01–T08，2026-12-17；三开关未实现，待方案） |
| | [M3c-12 命令面板](./04-功能交付档案/M3c-12-命令面板/README.md) | 命令面板重建：`Ctrl/Cmd+K` 主键 + `Ctrl+Shift+P` 备用、编辑器命令复用注册表工厂、应用 `app.*` 命令、章节动态项限已加载、搜索排序与最近使用、键盘/IME/a11y（已交付，W26，T01–T07，2026-12-17；web 1528 用例、typecheck/build 全绿，e2e 待 CI；`palette.enabled` 默认关，无后端与迁移） |
| | [M3c-13 右侧面板强化](./04-功能交付档案/M3c-13-右侧面板强化/README.md) | 右栏五身份（推荐/角色/生成/待处理/知识）与默认 `recommend`、旧深链重定向、负反馈三档与 7 天冷却、角色最近出场、待处理聚合与空间记忆、`Ctrl+Alt+方向键`（已交付，W20，T01–T08，2026-12-17；迁移 `1762800002300`） |
| | [M3c-14 选区菜单P1P2](./04-功能交付档案/M3c-14-选区菜单P1P2/README.md) | 选区语义化（五类本地分类、阈值 0.6）、实体联动（设定词/人名索引与同名纠正、阈值 0.7）、粒度扩展（注册表按粒度分组与 `when`，章节右键一致性检查接 W25a）、可发现性与信任（一次性提示/耗时短中长/无匹配回车执行首项）（已交付，W22，T01–T07，2026-12-17；契约 42/453、API 272/2612、web 209/1598 全绿；四开关默认关；无新增迁移） |
| | [M-Rec-1 智能推荐](./04-功能交付档案/M-Rec-1-智能推荐/README.md) | 一跳信号、行为降权、推荐理由与注入包（已交付，T01–T08，2026-12-14；灰度默认关闭） |
| | [M-Ed-5 多页签编辑](./04-功能交付档案/M-Ed-5-多页签编辑/README.md) | 前台单视图、后台页签、flush 与会话恢复（已交付，T01–T10，2026-12-14；开关默认关闭） |
| | [M-Ed-6 正文批注与知识引用](./04-功能交付档案/M-Ed-6-正文批注与知识引用/README.md) | 统一批注读取与段落边注、知识正文引用与默认自动收录（已交付，T01–T10，2026-12-17） |
| [M-Ed-7 工作台六项](./04-功能交付档案/M-Ed-7-工作台六项/README.md) | 布局预设、章节阶段流水线、会话恢复、节奏反馈、Markdown 拖入导入、语音输入（已交付，W19，T01–T10，2026-12-17；六开关默认关闭） |
| [M-Ed 正文编辑器优化](./04-功能交付档案/M-Ed-正文编辑器优化/README.md) | M-Ed-1～4 切片母档案（均已交付至细分档案）；W1–W4 后续波次未开工 |
| | [M-Ed-3/4 编辑器性能与联动](./04-功能交付档案/M-Ed-3-4-编辑器性能与联动/README.md) | 装饰层分级、长文性能、三面联动与快捷键注册表（已交付，T01–T08 全部完成，D01–D12 全过） |
| **工作流规范** | [文档编写规范](./08-工作流规范/文档编写规范.md) | 文档分类、格式、流程、质量检查、模板库 |
| **测试与质量** | [测试稳定性专项](./04-测试与质量/测试稳定性专项.md) | 抖动定义与复现率门槛、6 条已知清单、修复原则、CI 策略建议与批次排期（只读收口） |

---

## 二、阅读路径建议

| 角色 | 推荐阅读顺序 |
| --- | --- |
| 新成员入职 | 项目概述 → 目录结构 → 技术栈 → 开发规范 → 文档编写规范 |
| 后端开发 | 开发规范 → 技术栈 → 目录结构 → 对应功能档案 `02-技术方案.md` |
| 前端开发 | 开发规范（[02-前端规范与API约定](./02-技术与架构/开发规范/02-前端规范与API约定.md)）→ 目录结构 → 对应功能档案 `02-技术方案.md` |
| 产品/设计 | 项目概述 → 功能档案 `01-需求澄清.md` |
| 运维/部署 | [环境与依赖部署手册](./07-上线与运维/环境与依赖部署手册.md) → 项目概述（部署章节）→ 目录结构（版本控制建议）→ 开发规范（[04-安全与数据规范](./02-技术与架构/开发规范/04-安全与数据规范.md)） |

---

## 三、文档规范

所有文档遵循 [文档编写规范](./08-工作流规范/文档编写规范.md)：

- 单一事实来源（SSOT），同一信息只在一处权威正文定义；
- 结论先行，可执行、可验证；
- 代码改动必须同步对应文档（见文档编写规范 §5.7 更新触发表）；
- 站内链接一律相对路径，禁止 `file:///` 绝对链接；
- 合并与口径同步记录：2026-11-29 合并记录属历史过程留痕（工作稿已不在仓库，不进正式分类）。

---

## 四、文档状态约定

| 状态 | 含义 |
| --- | --- |
| 已落地 | 已发布且经维护人确认，随代码演进 |
| 规划中 | 已建档但功能未编码实现，仅作规划参考 |
| 冻结 | 功能上线后只读归档，不再改动 |

---

## 五、已知代码问题（文档同步时需关注）

以下为代码审计中发现的问题，随 P5-T3 安全复测全部关闭（见 [路线图 v1.6](./03-规划与路线/小说AI写作软件改造实施路线图.md) 变更登记）：

| 编号 | 问题 | 位置 | 状态 |
| --- | --- | --- | --- |
| C-001 | `require_admin` 装饰器为空壳，未真正校验会话 | `app.py` | ✅ 已修复：补齐会话/JWT 校验（见 [04-安全与数据规范 §二](./02-技术与架构/开发规范/04-安全与数据规范.md#二安全硬约束)） |
| C-002 | 管理密码明文存储于 `data/global_config.json` | `data/global_config.json` | ✅ 已修复：改 `werkzeug.security` 哈希或环境变量 |
| C-003 | PAT Token 落盘明文于 `data/works/*.json` | `work_manager.py` | ✅ 已修复：迁移环境变量 / 密钥服务 |
| C-004 | 会话仅存内存，服务重启即失效 | `app.py` | ✅ 已修复：引入持久化会话或短期 token |
