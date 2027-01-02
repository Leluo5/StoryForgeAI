# StoryForgeAI · AGENTS.md（AI 协作项目规则）

> 版本：v1.0 · 状态：生效（2026-12-30）
> 定位：AI 编码代理（ZCode / Claude Code / Cursor / Trae 等）进入本仓库的规则入口。只收录**会直接改变 AI 行为**的硬约束与命令；完整口径以 `docs/` 为唯一事实来源（SSOT），本文件与 `docs/` 冲突时以 `docs/` 为准，并回头修订本文件。
> 适用范围：全体研发与 AI 协作｜维护：随 [开发规范](docs/02-技术与架构/开发规范/README.md) 同步修订｜关联：[文档中心](docs/README.md)
> 条文默认强制；标注「建议」的才可取舍。

## 一、项目速览

专业小说 AI 写作软件。pnpm monorepo，前后端同栈 TypeScript。**旧 Flask / 原生 JS / JSON 存储链路已于 M4 退场**——不要再按 `app.py`、`modules/`、`static/js`、`data/*.json`、`pytest` 的口径写任何代码或文档。

| 位置 | 内容 |
| --- | --- |
| `apps/api` | NestJS 11 后端，全局前缀 `/api/v1`；按业务域分模块（`writing` / `revision` / `ai` / `plot` / `character` / `knowledge` / `annotation` / `runtime-flags` / `database` …）；BullMQ Worker 与 API 同进程 |
| `apps/web` | React 19 + Vite 6 前端：`workbench` / `editor`（ProseMirror）/ `persistence`（IndexedDB WAL）/ 各业务面板 / `api` |
| `packages/contracts` | **Zod 契约，前后端唯一接口真源**（含运行时开关 `runtime-flags.ts`）；包入口指向 `dist/`，**改完必须 build** |
| `packages/editor-schema` | ProseMirror 唯一文档 Schema（块级 `pid`、Markdown 白名单互转），不另起文档模型 |
| `packages/ui` · `packages/design-tokens` | 基础组件（前缀 `sf-`）与主题令牌（唯一令牌源 `tokens.css`） |
| `tests/e2e` · `tests/node` · `tests/perf` | Playwright 浏览器验收 / Node 原生用例 / 性能采样 |
| `infra/` · `scripts/` | Compose 与 Nginx / 验收与运维脚本 |
| `docs/` | 文档 SSOT：`02-技术与架构`、`08-工作流规范` 为权威；`04-功能交付档案`、`05-测试与验收报告` 为**只读留痕** |

运行时：Node `22.16.0`、pnpm `10.12.4`（`engines` 锁定）、PostgreSQL 16 + pgvector、Redis 7。TS 配置为 `strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`——不要为通过编译而放宽。

## 二、开工前先读（按任务路由）

开工前**必须**先读对应文档，不要凭猜测动手：

| 任务类型 | 先读 |
| --- | --- |
| 任何代码改动 | [技术栈](docs/02-技术与架构/技术栈.md) → [目录结构](docs/02-技术与架构/目录结构.md) → [开发规范索引](docs/02-技术与架构/开发规范/README.md)（留意各分册的「现网状态」标注） |
| 接口 / 契约 / 错误码 | `packages/contracts/src` + [接口契约](docs/02-技术与架构/接口契约.md) |
| 数据库结构 | [数据库迁移记录](docs/07-上线与运维/数据库迁移记录.md) + [架构决策记录](docs/02-技术与架构/架构决策记录/) |
| 功能开关 / 灰度 | [运行态开关治理技术方案](docs/02-技术与架构/运行态开关治理技术方案.md)、[灰度放量计划](docs/07-上线与运维/灰度放量计划-2026-12-20.md)、[默认关能力发布说明](docs/07-上线与运维/默认关能力发布说明-2026-12-23.md) |
| 前端 UI / 样式 / 动效 / 无障碍 | [DESIGN.md](DESIGN.md)（令牌、双主题、Motion、A11y 口径） |
| 编辑器 / 工作台 | [编辑器与工作台-卷册门户](docs/01-产品与设计/编辑器与工作台-卷册门户.md) |
| 写文档 | [文档编写规范](docs/08-工作流规范/文档编写规范.md) |
| 改测试 | [测试稳定性专项](docs/06-测试与质量/测试稳定性专项.md) |
| 宣称测试通过 | [回归宣称与证据口径](docs/08-工作流规范/回归宣称与证据口径.md) |

- **规则冲突时的优先级**：`contracts / 接口契约` → `总体架构 / 技术栈` → 产品卷册 → 仍生效的流程分册 → 历史分册（仅追溯）。
- **边界守卫**：需求阶段不写代码，设计阶段不写实现，编码阶段不改需求。
- **待拍板决策**：规划方案中标注「待拍板」的决策（D-x）由用户拍板，未拍板不进入对应批次；AI 不得自行选定后推进。

## 三、常用命令

```bash
pnpm install --frozen-lockfile                      # 安装（以锁文件为准，不手改 lock）
pnpm --filter @storyforge/contracts build           # 契约先 build——跑任何测试 / 构建前的必要前置

pnpm quality                                        # 静态门禁 = contracts build + lint + build（pre-commit 钩子跑的就是它）
pnpm typecheck                                      # 全仓 tsc --noEmit
pnpm lint                                           # 各包 tsc --noEmit；web / ui 另跑 eslint（jsx-a11y）
pnpm build

pnpm test:unit                                      # Web + packages 单测（无数据库，本地可跑）
pnpm --filter @storyforge/web exec vitest run src/<目录>   # 定向单测（推荐，快）
pnpm test:api                                       # API 用例：绝大多数直连真实 PostgreSQL，本地缺库会跳过或报错
pnpm test:e2e                                       # Playwright 浏览器验收，需 PG / Redis / Chromium

docker compose -f infra/docker-compose.yml up -d    # 本地 PostgreSQL（5433）+ Redis（6380）
pnpm --filter @storyforge/api migration:run         # 执行显式迁移
pnpm --filter @storyforge/api test:prepare          # 测试库清表 + 全量迁移 + 自举 author（e2e 前置）
pnpm --filter @storyforge/api start:dev             # 开发 API
pnpm --filter @storyforge/web dev                   # 开发 Web
```

本地没有数据库 / Chromium 时**不要伪造通过**：跑能跑的定向用例，其余在回执里逐条写「交 CI 覆盖」。

## 四、代码硬约束

### 4.1 契约先行

- 任何接口变更**先改 `packages/contracts`**，再改两端实现；前端不得自造类型绕过契约。
- 向后兼容优先：新增字段保持可选、枚举只追加不改语义、不删不改既有字段；破坏性变更须先问用户，并在提交 body 写 `BREAKING CHANGE:`。
- 请求 / 响应在边界用 Zod 校验；错误码与子码只从契约取，不手写字符串。

### 4.2 数据库

- 只走**显式 TypeORM 迁移**：`apps/api/src/database/migrations/<14 位时间戳>-<kebab>.ts`，并在 `data-source.ts` 的 `migrations` 数组登记。禁止 `synchronize: true`，禁止启动时自动迁移。
- 每条迁移必须有可执行的 `down`，并通过空库 up → down → up 双跑；新增迁移同批登记到 [数据库迁移记录](docs/07-上线与运维/数据库迁移记录.md)。
- 数据只经服务层事务读写；结构变更先写迁移与实体，再写服务。

### 4.3 功能开关与灰度

- 新能力一律**默认关**落地。开关真源：`packages/contracts/src/runtime-flags.ts`（`RUNTIME_FLAG_BINDINGS`）；服务端逻辑 `apps/api/src/runtime-flags/`；env 键登记 `apps/api/src/config/env.ts`；前端键 `apps/web/src/editor/feature-flags.ts`。
- 前端键与服务端键**成对登记**；关闭时必须「无入口、零请求」，后端关闭时前端同口径隐藏。
- 新开关同批归入灰度放量计划批次并更新默认关能力发布说明；不改既有开关的默认值（属维护人决策）。

### 4.4 安全与数据

- 密钥只进环境变量；**禁止**在源码、日志、响应、测试夹具出现明文 Token / `api_key` / 密码。`.env`、`infra/release.env`、`data/`、`data.backup-*/`、`legacy-data-snapshot/` 永不入库。
- 需要环境变量名时只读 `.env.example`；不要读取、打印或粘贴 `.env` / `infra/release.env` 的内容到对话、日志、回执。
- 对外响应脱敏：凭据类字段只回 `*_configured` 布尔，不回原值；存量凭据走 `aes-256-gcm` 应用层加密。
- 越权与资源不存在**一律 404**（不泄露存在性）：作品域资源先 `assertOwnedWork`。
- AI 生成结果**只进修订集**，不直接覆盖正文。
- 用户 / 外部内容渲染不得拼接 HTML（XSS）；文件上传校验扩展名白名单与大小，路径不拼接用户输入。

### 4.5 前端（`apps/web` · `packages/ui`）

- 样式一律引用令牌 `var(--*)`，禁止散落颜色 / 间距 / 圆角 / 字号 / 时长字面量（`999px` 胶囊除外）。新颜色必须同时定义 `:root` 与 `[data-theme="dark"]`，正文对比度 ≥ 4.5:1。
- Motion：禁止 `transition: all`；只过渡 `transform` / `opacity` / 颜色，禁止过渡 `width` / `height` / `top` / `left`；焦点环**不参与过渡**；有入场的浮层必须有对称退场；`prefers-reduced-motion` 下必须可关闭。
- 无障碍（WCAG 2.2 AA）：可交互元素必须有可见 focus（禁止 `outline: none` 无替代）；对话框用 `aria-labelledby` 关联标题；初始焦点用 ref + `useEffect`，**禁止 `autoFocus`**；功能图标配 `aria-label`，禁止 emoji 代替图标；可点区 ≥ 24×24px。
- 新增 `packages/ui` 原语必须同步 APG 键盘行为与组件测试；`eslint-disable` 必须带理由。
- 禁止 `< 12px` 正文、`vw/vh` 字号、纯黑 `#000`、卡片嵌套、多层阴影。
- 不引入新的样式方案、状态库或格式化工具（无预处理器、无 Prettier / Biome）；新增依赖先问用户。

### 4.6 测试

- 改行为必补测试：单测与源文件同目录 `*.test.ts(x)`；API e2e 在 `apps/api/test/*.e2e-spec.ts`；浏览器验收在 `tests/e2e/*.spec.ts`。
- 同步依据必须是可观测状态：**禁止新增 `sleep` / `waitForTimeout`，禁止放大固定超时**作为主要同步手段。
- **禁止**用删除断言、放宽为「存在即可」、默认开启重试来换绿色；确需调整断言，在 PR 写明原验收点、新写法与等价性。
- 禁止 `git commit --allow-empty` 重跑 CI。
- 用例内修改的 `process.env` / 全局 mock / `localStorage` 必须在本文件内恢复，不得删除其他文件的基线。
- 性能门禁写实测 P95 与阈值，并注明本地与 CI 阈值不同、绝对耗时不跨机比较。

## 五、工作流

- **分支**：从 `main` 切 `feat/<描述>` / `fix/<描述>` / `docs/<描述>`（小写、`-` 分隔），经 PR 合入 `main`；**禁止**直接在 `main` 上提交或 push。
- **PR**：一个 PR 只做一件事（代码与纯文档分开）；合并方式 **merge commit，不 squash**（保留逐提交证据）；单次变更 ≤ 500 行，超出先拆。
- **提交信息**：Conventional Commits——`<type>(<scope>): <subject>`，subject 用中文、≤ 50 字符、不加句号；`type` 取 `feat` / `fix` / `docs` / `refactor` / `test` / `perf` / `style` / `chore`；一个提交只做一件事。
- **AI 不主动 commit / push**：改动完成后给出摘要与建议的提交信息，由用户确认后再提交。
- **文档同批同步**（改代码必做，不得延后）：

  | 改动 | 必同步 |
  | --- | --- |
  | 契约 / 接口 / 错误码 | 升 [接口契约](docs/02-技术与架构/接口契约.md) 版本并补变更记录 |
  | 新迁移 | [数据库迁移记录](docs/07-上线与运维/数据库迁移记录.md) |
  | 新开关 | 灰度放量计划 + 默认关能力发布说明 |
  | UI 口径 / 无障碍 / 动效 | [DESIGN.md](DESIGN.md) |
  | 架构级决策 | 新增 ADR 到 `docs/02-技术与架构/架构决策记录/` |
  | 修 BUG | `docs/BUG修复文档/` 新建修复报告 |
  | 实质性变更 | 在 [文档中心](docs/README.md) §四 追加一条并升版本号 |

- 文档只**增量更新**：版本号单调递增、保留变更历史、链接用相对路径、不用 Emoji；`docs/04`、`docs/05` 是只读留痕，不得改写。
- 新文档放 `docs/` 对应目录，**不要在仓库根目录新建报告 / 日志**（`AGENTS.md`、`DESIGN.md` 等工具约定的根文件除外）；运行产物（`*.log`、`test-results/`、`playwright-report/`）不入库。

## 六、验证与汇报口径

- **禁止口头宣称「测试通过」**。必须贴实际命令与输出摘要：用例文件数 / 用例数 / 失败数，以及未跑项。
- **本地跑过 ≠ 全量回归全绿**。「全量回归全绿」只认 CI 必需检查在**被测 commit** 上的结论，回执固定三段式（见 [回归宣称与证据口径](docs/08-工作流规范/回归宣称与证据口径.md)）：

  ```markdown
  - 代码 commit：`<40 位 sha>`
  - CI 运行：<run 链接>
  - 阶段清单：静态质量门禁 pass；单元测试 pass；单元与 API E2E (1)–(4) pass；浏览器 E2E pass / skipped（原因）
  ```

- 纯文档 PR 的 CI 是跳过式绿灯，**不是**回归证据。
- 重试后才通过的用例必须标「重试通过」，不得写成首次通过；疑似抖动先登记再放行。
- 结论不得超出证据范围（必需检查通过 ≠ 真实模型质量通过）。

## 七、速查：不要做

- 不要按 Flask / `static/js` / `data/*.json` / `pytest` 的旧口径写代码或文档
- 不要直接改 `main`、不要 squash 合并、不要空提交重跑 CI
- 不要 `synchronize: true`、不要启动时自动迁移
- 不要把 `.env*`（`.env.example` 除外）、`infra/release.env`、`data/`、备份目录纳入版本库（git）
- 不要读取或打印 `.env` / `infra/release.env` 的内容；需要变量名看 `.env.example`
- 不要在响应 / 日志 / 前端暴露明文密钥
- 不要硬编码样式字面量、不要只改一个主题、不要 `transition: all`、不要过渡 layout 属性
- 不要 `autoFocus`、不要 `innerHTML` 拼接、不要 `outline: none` 无替代
- 不要 `sleep` / `waitForTimeout`、不要删断言或默认重试换绿
- 不要改 CI 门禁与分支保护口径、`infra/` 端口、开关默认值（属维护人决策，先问）
- 不要替用户拍板「待拍板」决策；不要主动 commit / push

## 八、维护

本文件随 [开发规范](docs/02-技术与架构/开发规范/README.md)、[技术栈](docs/02-技术与架构/技术栈.md)、[DESIGN.md](DESIGN.md) 同步修订；发现与 `docs/` 冲突或命令失效，先修本文件。

| 版本 | 日期 | 说明 |
| --- | --- | --- |
| v1.1 | 2027-01-02 | 修正「改测试」行路径：`docs/04-测试与质量/` 已更名 `docs/06-测试与质量/`（补回建仓以来空缺的 06 编号，消除与 `04-功能交付档案` 的编号重复） |
| v1.0 | 2026-12-30 | 新建：从 `docs/` 提炼 AI 协作硬约束、常用命令与证据口径 |
