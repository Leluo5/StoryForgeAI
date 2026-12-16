# 《M-Ed-7-工作台六项》功能交付档案

> 版本：v1.0 · 状态：已完成（2026-12-17）
> 项目：StoryForgeAI —— 面向小说作者的专业 AI 写作工作台
> 类型：功能交付档案
> 设计来源：[工作台强化设计](../../01-产品与设计/工作台强化设计.md)（已评审，2026-12-02）、[写作工作台跨面协议](../../01-产品与设计/写作工作台跨面协议.md)
> 关联：[M-Ed-3/4 编辑器性能与联动](../M-Ed-3-4-编辑器性能与联动/README.md)（T03/T04 选区联动已在该切片交付）、[M-Ed-5 多页签编辑](../M-Ed-5-多页签编辑/README.md)、[M3c-9 章节导航](../M3c-9-章节导航/README.md)

## 一、范围

对应路线图 W19「工作台六项」（18.5 人日口径），设计文档 §二–§七：

| 编号 | 任务 | 交付内容 | 状态 |
| --- | --- | --- | --- |
| T01 | 布局预设模型与四内置 | `layout-presets.ts`：写作 / 改稿 / 设定 / 推演四内置，宽度区间与非法枚举归一 | 已交付 |
| T02 | 自定义预设与跨面协议对齐 | `workbench.layout.v1` 本地持久化、自定义 ≤2、删除回落写作；宽度复用既有 `storyforge-workbench` 面板状态，不新增第二套宽度键 | 已交付 |
| T03 | 选区上下文事件与实体索引 | 由 M-Ed-4 T04 交付（`selection:context` / `selection:clear`、150ms 防抖、`classifySelection`） | 已交付（复用） |
| T04 | 三面联动与降级 | 由 M-Ed-4 T05/T06 交付（左右栏订阅、`LinkageSelectionCard`、无锚点降级） | 已交付（复用） |
| T05 | 章节阶段字段、流转与菜单 | 迁移 `1762800001700-chapter-stage-pipeline`（`stage_updated_at`）；`ChapterStageService` 流转校验 + 审计；`PATCH /chapters/:chapterId/stage` 由 `CHAPTER_STAGE_PIPELINE` 默认关；元信息弹窗按合法流转收窄选项，保存后按阶段切默认右栏 | 已交付 |
| T06 | 会话恢复与 flush 对接 | `session-restore.ts`：按作品隔离、最近 3 个作品、整体 ≤64KB、章节已删除不提示；面板/宽度/开合/页签/滚动/光标 500ms 防抖写入，恢复前确认，不覆盖未保存正文（正文恢复走 WAL） | 已交付 |
| T07 | 节奏反馈底栏与目标 | `writing-rhythm.ts` + 底栏：本次会话字数、专注时长、修订密度、目标进度；纯本地计算、不进右栏 | 已交付 |
| T08 | 拖拽导入与引用块 | `markdown-import.ts` 本地解析（`#` 卷 / `##` 章 / 无标题单章）+ 预览确认；`POST /works/:workId/import/markdown` 由 `WORKBENCH_IMPORT` 默认关，单事务整批成功或回滚；知识条目拖入正文的引用块依赖 M-Ed-6 的正文引用节点，本切片不含 | 已交付（引用块待 M-Ed-6） |
| T09 | 语音输入与降级 | `use-speech-input.ts` + 章节信息条入口：Web Speech API 优先、不支持时禁用并提示系统输入法、识别结果写入当前光标 | 已交付 |
| T10 | 测试、性能与灰度 | 六开关默认关；契约、纯函数、组件、真实库服务与灰度 e2e；全量门禁见 §三 | 已交付 |

## 二、开关与回滚

| 开关 | 默认 | 关闭态行为 |
| --- | --- | --- |
| `workbench.layout` | 关 | 不渲染布局预设条，三栏宽度仍按既有记忆 |
| `workbench.session` | 关 | 不写/不恢复 `workbench.session.v1` |
| `workbench.stage` | 关 | 元信息弹窗不限制阶段选项；`PATCH /stage` 后端 404，`/meta` 保持 W21 自由赋值 |
| `workbench.rhythm` | 关 | 不渲染底栏节奏 |
| `workbench.import` | 关 | 不接受拖入预览；后端导入端点 404 |
| `workbench.voice` | 关 | 不渲染语音入口 |

前端开关为作者维度本地灰度；后端 `CHAPTER_STAGE_PIPELINE` / `WORKBENCH_IMPORT` 默认关，关闭态返回 404 与开关错误码。

## 三、验证

- 契约：`chapter-navigation.test.ts` 阶段段 3 用例、`workbench-import.test.ts` 4 用例；契约全量 35 文件 / 410 用例全绿。
- 后端：`chapter-stage.service.test.ts` 5、`work-import.service.test.ts` 3、`chapter-navigation.service.test.ts` 4、`test/workbench.e2e-spec.ts` 4（两开关矩阵、非法流转 409、预览后导入）全部在真实 PostgreSQL 17 + pgvector 0.8.0 与 Redis 上通过。
- 前端：`layout-presets` 5、`session-restore` 4、`writing-rhythm` 3、`markdown-import` 5、`use-speech-input` 3、组件 7、`feature-flags` 23、`workbench-page` 16（含预设切换与底栏开关接入）。
- 迁移：`1762800001700` 隔离库 up/down/up 通过，迁移总数 67 条；记录见[数据库迁移记录](../../07-上线与运维/数据库迁移记录.md) §4.14 与 §5。
- 全量门禁：`pnpm -r lint`、`pnpm -r build` 通过；全量 API 257 文件 / 2508 用例、web 188 文件 / 1500 用例、契约 35 文件 / 410 用例全绿。

## 四、遗留与边界

1. T03/T04 复用 M-Ed-4 交付，不重复实现；本切片只补「布局/阶段/恢复/节奏/输入」五项。
2. 知识条目拖入正文生成「引用块」需要正文引用节点（M-Ed-6 / W27 范围），本轮不做；导入只处理桌面 Markdown / 文本大纲。
3. 语音输入依赖浏览器 Web Speech API，Firefox 等不支持环境下按钮禁用并提示系统输入法，不报错。
4. 会话恢复不保存正文、不与 `sessionStorage['editor.tabs']` 双写；恢复只涉及布局与滚动/光标。
