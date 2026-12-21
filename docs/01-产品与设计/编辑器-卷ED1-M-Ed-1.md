# 编辑器 / 工作台 · 卷 ED1 · M-Ed-1

> 版本：v1.0 · 状态：**N2 合并卷**（2026-12-21）  
> 簇：写作工作台正文编辑器  
> 源分册：M-Ed-1 详细设计 · 交互细则 · 组件测试用例  
> 门户：[编辑器与工作台-卷册门户](./编辑器与工作台-卷册门户.md)

---

## 卷册导读

| 部 | 锚点 | 原文件 |
|----|------|--------|
| 第一部 详细设计 | [#part-ed1-design](#part-ed1-design) | 写作工作台正文编辑器M-Ed-1详细设计.md |
| 第二部 交互细则 | [#part-ed1-ux](#part-ed1-ux) | 写作工作台M-Ed-1交互细则.md |
| 第三部 组件测试 | [#part-ed1-test](#part-ed1-test) | 写作工作台M-Ed-1组件测试用例.md |


---

## 第一部　M-Ed-1 详细设计 {#part-ed1-design}

> 源分册：`写作工作台正文编辑器M-Ed-1详细设计.md`（N2；快照 `_archive/editor-cluster/2026-12-21-n2-ED1/`）

### 一、范围与成功标准

#### 1.1 范围内（M-Ed-1）

| # | 能力 | 用户价值 |
|---|------|----------|
| 1 | **选区右键菜单（完整结构）** | 创作动作按组可达；有/无选区两套可见集 |
| 2 | **可执行：注释 / 编辑 / 导出** | 评论、待办、剪切复制粘贴、格式、复制为 MD |
| 3 | **可执行：知识搜索（选区）** | 一键打开方案 D 抽屉并填入选区 query |
| 4 | **AI / 角色子项占位** | 菜单位与 `when` 就绪；执行体 M-Ed-2/联动迭代，本切片禁用或 toast「即将推出」 |
| 5 | **焦点模式基线** | 收侧栏、正文限宽居中；退出恢复侧栏意图 |
| 6 | **底栏** | 字数、保存状态、焦点开关；与顶栏保存状态同源 |
| 7 | **统一命令** | 右键 / 快捷键 / 命令面板共用 `EditorCommand` |
| 8 | **键盘与无障碍** | `Shift+F10`、方向键、Esc、ARIA menu |

#### 1.2 非范围

| 项 | 归属 |
|----|------|
| AI 续写/润色执行、InlineAIPreview、修订接受 | M-Ed-2 |
| 划词浮条默认开启、GenerationExtras 入菜单 | M-Ed-2 / 设置项 |
| 打字机滚动、章节目标字数进度条 | M-Ed-4 |
| 装饰层视口化、角色子菜单虚拟列表 | M-Ed-3 |
| 改变 WAL / 修订 / 评论数据模型 | 沿用 M1/M2 |

#### 1.3 成功标准（摘要）

- 有选区右键可见五组结构；无选区时 AI 改写类与「复制选区」类正确隐藏/禁用。  
- 添加评论走既有划词评论锚点；只读/冲突时写类与 AI 占位禁用。  
- 「搜索知识库（用选区）」打开左侧抽屉且搜索框为选区文本（合理截断）。  
- 焦点模式进入/退出后侧栏意图可恢复；编辑器最小宽约束不破（≥480px 规则仍由布局层保证）。  
- 底栏字数与保存状态与真实持久化一致，不用固定延时假装成功。  
- 菜单全键盘可操作；`prefers-reduced-motion` 下无位移动画。

---

### 二、组件树

```text
ManuscriptEditorShell
├── EditorToolbar                    // 可折叠；M-Ed-1 至少：撤销重做、加粗/斜体、焦点入口
├── ManuscriptEditor                 // ProseMirror 根
│   ├── EditorView
│   ├── DecorationPlugin             // 既有 roleMarks / 评论高亮（本切片不改算法）
│   ├── ContextMenuBridge            // 监听 contextmenu / Shift+F10，算锚点
│   └── SelectionTracker             // 输出 from/to/text/empty 供命令 when
├── EditorContextMenu                // Portal 菜单
│   ├── MenuGroup (annotate | ai | knowledge | role | edit | export)
│   ├── MenuItem / SubMenu
│   └── MenuSeparator
├── EditorStatusBar
│   ├── WordCountDisplay
│   ├── SaveStateIndicator           // 与顶栏同源 store
│   └── FocusModeToggle
└── FocusModeController              // 收/展侧栏意图快照与恢复
```

可选（M-Ed-1 默认关闭，仅预留挂载点）：

```text
SelectionActionBar                   // 划词浮条；设置 flag 开启
```

---

### 三、EditorCommand 契约

```ts
/** 菜单分组，顺序即展示顺序 */
export type EditorCommandGroup =
  | 'annotate'
  | 'ai'
  | 'knowledge'
  | 'role'
  | 'edit'
  | 'export';

export type EditorCommandContext = {
  workId: string;
  chapterId: string;
  /** ProseMirror 坐标 */
  from: number;
  to: number;
  empty: boolean;
  selectionText: string;
  /** 选区字符数（规范化后，用于阈值） */
  selectionLength: number;
  isReadonly: boolean;
  saveState:
    | 'local_saving'
    | 'local_saved'
    | 'syncing'
    | 'synced'
    | 'offline_pending'
    | 'conflict'
    | 'save_failed'
    | 'restoring';
  /** 是否允许写正文（无写权标签页等） */
  canWrite: boolean;
  mode: 'richtext' | 'markdown';
};

export type EditorCommand = {
  id: string;
  label: string;
  group: EditorCommandGroup;
  /** 快捷键展示用，实际绑定在 keymap */
  shortcut?: string;
  /** 默认 true；返回 false 则隐藏（优先于 disabled） */
  when?: (ctx: EditorCommandContext) => boolean;
  /** 可见但不可点 */
  disabled?: (ctx: EditorCommandContext) => boolean;
  disabledReason?: (ctx: EditorCommandContext) => string | undefined;
  run: (ctx: EditorCommandContext) => void | Promise<void>;
  children?: EditorCommand[];
};
```

#### 3.1 注册表（M-Ed-1 落地项）

| id | group | label | when / disabled 要点 | run（M-Ed-1） |
|----|-------|-------|----------------------|---------------|
| `annotate.comment` | annotate | 添加评论 | 只读禁用 | 打开划词评论 UI，锚点=当前选区 |
| `annotate.todo` | annotate | 添加待办 | 只读禁用 | 创建待办，标题=选区摘要截断 |
| `ai.continue` | ai | AI 续写… | 冲突/恢复中/只读禁用 | M-Ed-1：disabled 或 toast 即将推出 |
| `ai.polish` | ai | AI 润色… | 同上；`selectionLength < 4` 禁用 | 同上 |
| `ai.expand` | ai | AI 扩写 / 缩写… | 同上 | 同上 |
| `ai.rewrite` | ai | AI 改写（保持设定）… | 需非空选区 | 同上 |
| `knowledge.quote` | knowledge | 引用到知识库… | 需非空选区 | 打开快速录入草稿，body=选区 |
| `knowledge.search` | knowledge | 搜索知识库（用选区） | 需非空选区 | 打开方案 D + query=截断选区 |
| `knowledge.recommend` | knowledge | 相关推荐（选区） | 需非空选区 | 写入 RecommendContext.selection 并展开右栏（若布局允许） |
| `role.mention` | role | @ 角色 / 插入角色名 | children 动态 | M-Ed-1：子菜单列角色名并插入纯文本；过长列表可先截断 Top N +「打开角色版图」 |
| `role.markAppearance` | role | 标记角色出场… | 需非空选区或段 | M-Ed-1：占位或打开既有关联 UI（若已有 API） |
| `edit.cut` / `copy` / `paste` | edit | 剪切/复制/粘贴 | 系统能力 | 标准 exec |
| `edit.bold` / `italic` / `clearMarks` | edit | 加粗/斜体/清除格式 | Schema 允许时 | 事务 |
| `export.copyMarkdown` | export | 复制为 Markdown | 需非空选区 | editor-schema 序列化到剪贴板 |
| `export.selection` | export | 导出选区… | 需非空选区 | M-Ed-1：可先仅「复制纯文本」 |

**选区阈值**：`MIN_AI_SELECTION = 4`（字符，按 `selectionText` 长度）。低于阈值时润色/改写类 `disabled`，`disabledReason` 提示扩大选区。

**无选区（empty）**：隐藏或 `when=false`：`ai.polish`、`ai.expand`、`ai.rewrite`、`knowledge.*` 中依赖选区文本者、`export.copyMarkdown`、`edit.cut`（无选区剪切无意义）等；保留 `ai.continue`（从此处续写）、`edit.paste`、`annotate.comment`（按产品对空锚点策略，若评论必须划词则 empty 时禁用并说明）。

---

### 四、选区右键菜单交互

#### 4.1 打开

| 触发 | 处理 |
|------|------|
| `contextmenu`（编辑器内容区） | `preventDefault`；根据 pointer 与选区算 fixed 坐标 |
| `Shift+F10` 或上下文键 | 在选区末端或光标处打开 |
| 触控长按 | 同右键（与浏览器竞争时以编辑器区域为准） |

定位：优先选区末端下方 4px；若溢出视口则翻转到上方/左收紧。z-index 高于正文装饰、低于模态。

#### 4.2 关闭

- 点击菜单外、Esc、执行无 submenu 的项成功后、选区被键盘取消导致 ctx 失效时。  
- 打开 submenu 时不关闭根菜单。

#### 4.3 状态机

```text
                    ┌──────────────┐
                    │    idle      │
                    └──────┬───────┘
              open_request │
                    ┌──────▼───────┐
            ┌───────│    open      │───────┐
            │       └──────┬───────┘       │
         Esc/outside    item w/ children   item run
            │              │               │
            │       ┌──────▼───────┐  ┌────▼─────┐
            │       │   submenu    │  │ executing│
            │       └──────┬───────┘  └────┬─────┘
            │          back/Esc         done/error
            │              │               │
            └──────────────┴───────────────┘
                           idle
```

- `executing`：短同步命令（复制/加粗）可立即回 idle；异步（打开抽屉）不阻塞编辑器输入。  
- M-Ed-1 无 `preview` 态（属 M-Ed-2 AI 预览）。

#### 4.4 分组渲染顺序

固定：`annotate` → `ai` → `knowledge` → `role` → `edit` → `export`。  
组内无任何 `when` 为真的项则整组不渲染，且不渲染该组前的多余 separator。

#### 4.5 与浏览器原生菜单

- 编辑器 `ProseMirror` 根节点 `onContextMenu` 默认 `preventDefault`。  
- 用户设置 `editor.useSystemContextMenu = true` 时不拦截（逃生门）。  
- 设置项文案：使用浏览器原生菜单（将失去创作快捷动作）。

---

### 五、焦点模式基线

#### 5.1 行为

| 项目 | 标准模式 | 焦点模式 |
|------|----------|----------|
| 左知识库抽屉 | 用户意图 | 强制收起到条带或关闭（记 `leftWasExpanded`） |
| 右推荐/上下文 | 用户意图 | 收为条带或关闭（记 `rightWasExpanded`） |
| 正文 | flex 填满 | 水平居中，`max-width: 40em`（可 token 化 36–42em） |
| 顶栏 | 完整 | 可保持；非错误 toast 降频 |
| 工具栏 | 用户折叠状态 | 默认可继续折叠，不强制藏 |

#### 5.2 切换

- UI：`EditorStatusBar` 开关；工具栏图标；快捷键建议 `Ctrl+\\`（可配置）。  
- 进入：快照侧栏展开意图 → 收侧栏 → 加 body class / data 属性 `data-focus-mode=true`。  
- 退出：恢复快照意图；若当前视口宽不足以同时展开，走既有布局避让（编辑器 ≥480px 优先）。  
- Esc：若无菜单/模态打开，则退出焦点模式（与菜单 Esc 分层：先关菜单再退焦点）。

#### 5.3 FocusModeController 伪代码

```ts
type ChromeIntent = { left: 'expanded' | 'collapsed' | 'hidden'; right: 'expanded' | 'collapsed' | 'hidden' };

function enterFocus(getIntent: () => ChromeIntent, apply: (i: ChromeIntent) => void) {
  snapshot = getIntent();
  apply({ left: 'collapsed', right: 'collapsed' });
  setFocusMode(true);
}

function exitFocus(apply: (i: ChromeIntent) => void) {
  setFocusMode(false);
  apply(snapshot ?? { left: 'collapsed', right: 'collapsed' });
  // 布局层二次校正宽度
}
```

---

### 六、底栏字数与保存状态

#### 6.1 字数

| 指标 | 口径（M-Ed-1 默认） |
|------|---------------------|
| 本章字数 | 规范化纯文本字符数：**计入**中文与中文标点；**不计入**纯空白（空格/换行/制表）。与导出统计同一函数 `countChapterChars(doc)` |
| 展示 | `本章 12,345 字`；变化防抖 200ms 以免每键重算 |

全文/今日新增可在底栏用次要样式预留，M-Ed-1 可不实现今日会话计数。

#### 6.2 保存状态

与顶栏共用同一 store 字段（总设计 §5.3），底栏仅只读展示缩短文案：

| saveState | 底栏文案 |
|-----------|----------|
| local_saving | 本地保存中 |
| local_saved | 本地已保存 |
| syncing | 同步中 |
| synced | 已同步 |
| offline_pending | 离线待同步 |
| conflict | 版本冲突 |
| save_failed | 保存失败 |
| restoring | 恢复中 |

禁止用定时器在未收到确认时显示「已同步」。

---

### 七、知识搜索与推荐信号（轻量）

#### 7.1 `knowledge.search`

1. `query = selectionText.trim().slice(0, 200)`  
2. 派发工作台事件或调用既有抽屉 API：`openKnowledgeDrawer({ scope: 'work' | 'last', query })`  
3. 若左抽屉因焦点模式收起，先临时展开抽屉（不退出焦点也可，产品偏好：**搜索时允许展开左抽屉**，关闭后若仍在焦点模式则再收起）。

#### 7.2 `knowledge.recommend`

1. 更新 `RecommendContext.selection = { text, from, to, chapterId }`  
2. 触发推荐刷新（沿用防抖）  
3. 若右栏为条带，展开为 dock（宽度不足则 overlay，避让规则不变）

#### 7.3 `knowledge.quote`

打开快速录入/新建条目面板，预填 `body` 或 `content` = 选区文本，来源带 `chapterId` + 可选字符偏移（若字段已有）。

---

### 八、与既有模块衔接

| 模块 | 衔接 |
|------|------|
| 评论 M2 | `annotate.comment` → 既有划词评论创建；锚点映射失败标失联策略不变 |
| 待办 M2 | `annotate.todo` → 创建 open 待办，关联 chapter |
| 方案 D 抽屉 | `knowledge.search` / quote |
| 推荐 | `RecommendContext.selection`；无则新增可选字段，fail-open |
| 布局避让 | 焦点模式收栏后的恢复走同一套宽度计算 |
| 多标签写权 | `canWrite=false` 时禁用所有写与 AI 占位 |
| 冲突/恢复 | `saveState in ('conflict','restoring')` 禁用写与 AI |

---

### 九、快捷键（M-Ed-1）

| 动作 | 默认 |
|------|------|
| 上下文菜单 | `Shift+F10` |
| 焦点模式切换 | `Ctrl+\\` |
| 添加评论 | `Ctrl+Alt+M` |
| 加粗 / 斜体 | `Ctrl+B` / `Ctrl+I` |
| 命令面板 | `Ctrl+K`（既有） |

冲突以可配置层覆盖；文档列出默认即可。

---

### 十、验收映射

详见 [写作工作台正文编辑器验收用例](./编辑器-卷ED5-验收与周边.md#part-ed5-tc) 中 **TC-ED-MENU-***、**TC-ED-FOCUS-***、**TC-ED-STATUS-***、**TC-ED-KB-***（M-Ed-1 子集）。  
AI 执行类 TC-ED-AI-* 归 M-Ed-2，本切片仅验收禁用与占位行为。

---

### 十一、实现任务拆分（建议）

| 序号 | 任务 | 说明 |
|------|------|------|
| T1 | `EditorCommand` 类型与注册表 | 含 when/disabled |
| T2 | `EditorContextMenu` UI + 状态机 | 含键盘与 ARIA |
| T3 | `ContextMenuBridge` 接入 ProseMirror | preventDefault 与设置逃生 |
| T4 | 注释/编辑/导出 run 接既有能力 | 评论、clipboard、schema |
| T5 | 知识 search/quote/recommend 接线 | 抽屉 + RecommendContext |
| T6 | FocusModeController + 底栏 | 意图快照、字数、保存态 |
| T7 | 单测 + 组件测 | 菜单 when 矩阵、焦点恢复 |
| T8 | 文档与契约 | 若 RecommendContext 新增字段则补接口说明 |

---

### 十二、开放与后续

- 角色子菜单过长：M-Ed-1 可 Top 20 + 搜索框占位；虚拟列表 M-Ed-3。  
- AI 项展示但禁用 vs 隐藏：默认 **展示并 disabled**，避免用户以为没有 AI 入口。  
- 空选区评论：与评论产品确认；若必须非空选区，则 empty 时禁用并 `disabledReason`。


---

## 第二部　M-Ed-1 交互细则 {#part-ed1-ux}

> 源分册：`写作工作台M-Ed-1交互细则.md`（N2；快照 `_archive/editor-cluster/2026-12-21-n2-ED1/`）

### 一、范围、术语与两条总原则

#### 1.1 本期包含

| 编号 | 内容 |
| --- | --- |
| A | 五组菜单的**结构、定位、键盘、关闭、禁用**规则 |
| B | 15 个动作的逐项交互（含无选区变体） |
| C | 焦点模式与打字机模式的进出、侧栏恢复、Esc 优先级 |
| D | 底栏字数、今日新增、章节目标进度 |
| E | 工具栏折叠 |
| F | 组件树、Props、hooks、状态机、时序 |

#### 1.2 术语

| 术语 | 含义 |
| --- | --- |
| 选区快照 | 菜单打开瞬间记录的 `{from, to, text, baseVersion}`，动作一律基于快照而非实时 selection |
| 上下文否决 | 当前上下文不允许（只读、冲突、选区过短），**禁用并说明原因** |
| 能力缺失 | 依赖功能未就绪（知识库、推荐、roleMarks），**不渲染该项** |
| 恢复意图 | 进入焦点模式前左右侧栏的展开状态 |

#### 1.3 两条总原则

**C7 · 隐藏优于禁用**：能力缺失时隐藏菜单项，上下文不满足时禁用并给原因。用户无法通过任何途径完成的事，禁用只会制造疑问；能通过别的操作（解除只读、扩大选区）解决的事，禁用是可行动的提示。

**C8 · 快照一致**：菜单打开后，所有动作读取打开瞬间的选区快照与 `baseVersion`。菜单存活期间的滚动、点击、IME 输入不得改变动作作用范围；快照失效（版本变化）时动作以 409 结束，不静默降级到新选区。

---

### 二、组件树

#### 2.1 结构

```text
WorkbenchPage                         （既有三栏壳，新增 mode class）
├── WorkbenchTopBar                   （既有；焦点模式下精简）
├── WorkbenchGrid                     （既有 --left-width/--right-width）
│   ├── LeftRail                      （章节树 / 知识库抽屉宿主）
│   ├── ManuscriptPane                ← 本期主要改造面
│   │   ├── EditorToolbar             ★ 新增（可折叠）
│   │   ├── ManuscriptEditor          （既有 ProseMirror 根）
│   │   │   └── EditorContextMenuHost ★ 新增（portal 容器锚点）
│   │   └── EditorStatusBar           ★ 新增（字数 / 目标 / 模式 / 保存态）
│   └── RightRail                     （推荐 / 角色 / 工具，本期只做让路）
├── EditorContextMenuPortal           ★ 新增（React portal → document.body）
│   ├── MenuSurface
│   │   ├── MenuGroup
│   │   │   └── MenuItem / MenuSeparator
│   │   └── SubmenuSurface            ★ 同组件递归，最多 2 级
│   └── MenuAriaLive                  （动作结果播报，sr-only）
└── FocusModeScrim                    （可选，焦点模式下侧栏条带的可点区域）
```

#### 2.2 组件职责与 Props

| 组件 | 职责 | 关键 Props | 备注 |
| --- | --- | --- | --- |
| `ManuscriptPane` | 组合工具栏/编辑器/状态栏；承载 mode class | `mode`、`onModeChange`、`restoreIntent` | 不持有编辑器实例 |
| `EditorToolbar` | 精简格式栏 | `collapsed`、`onToggleCollapse`、`commands` | 折叠状态持久化 |
| `ManuscriptEditor` | ProseMirror 根；注册菜单插件 | `view`、`chapterId`、`workId`、`readonly`、`baseVersion` | 既有组件，只加插件与 ref |
| `EditorContextMenuHost` | ProseMirror 插件 ↔ React 的桥 | `onRequestMenu(payload)` | 插件只上报坐标与快照，不渲染 |
| `EditorContextMenuPortal` | 定位、翻转、焦点陷阱、键盘 | `open`、`anchor`、`snapshot`、`commands`、`onClose` | 通过 portal 挂 body，避免被 overflow 裁剪 |
| `MenuSurface` | 分组渲染、roving tabindex | `groups`、`activeIndex`、`onInvoke` | 只渲染，不做业务判断 |
| `MenuItem` | 单项：标签、快捷键、子菜单箭头、禁用原因 | `item`、`state`、`onHoverIntent` | 禁用项保留 `title`/`aria-describedby` |
| `SubmenuSurface` | 二级菜单 | `items`、`parentRect` | 左右翻转规则见 §3.2 |
| `EditorStatusBar` | 字数、今日新增、目标进度、模式开关 | `chars`、`todayChars`、`goal`、`mode` | 纯展示 + 两个开关回调 |
| `MenuAriaLive` | 动作结果与错误播报 | `message` | `aria-live="polite"` |

#### 2.3 hooks

| Hook | 职责 | 返回 |
| --- | --- | --- |
| `useEditorCommands(ctx)` | 构建/过滤命令树，缓存 `when` 结果 | `groups: MenuGroup[]` |
| `useContextMenu()` | 打开/关闭、定位、键盘索引、焦点归还 | `{ open, anchor, activeIndex, ... }` |
| `useWorkbenchMode()` | 标准/焦点/打字机、恢复意图、持久化 | `{ mode, setMode, restoreIntent }` |
| `useCharacterCount(doc, chapterId)` | 规范化字数、今日增量 | `{ chars, todayChars }` |
| `useMenuPosition(anchor, size)` | 翻转与视口 clamp | `{ top, left, placement }` |

#### 2.4 依赖方向

```text
ManuscriptEditor（插件） ──上报──▶ EditorContextMenuHost ──▶ Portal（React）
                                        │
                                        ▼
                                 useEditorCommands（读 registry）
                                        │
                                        ▼
                                   EditorCommand.run(ctx)
                                        │
                     ┌──────────────────┼──────────────────┐
                     ▼                  ▼                  ▼
              M2 评论/修订        剪贴板/格式事务      M3c-3 抽屉 / 推荐上下文
```

**约束**：插件层不 import React；Portal 层不 import ProseMirror 具体实现，只接受 `EditorCommand` 与快照。二者通过 `host` 组件桥接，保证可单测。

---

### 三、交互细则

#### 3.1 打开

| 触发 | 行为 | 备注 |
| --- | --- | --- |
| 鼠标右键 | `preventDefault()`，记录快照，打开菜单 | 仅在编辑器区域内接管；输入框外仍用系统菜单 |
| `Shift+F10` / 菜单键 | 同右键，锚点为当前选区或光标 | 键盘等价路径必须完整 |
| 触控长按 ≥ 500ms | 同右键 | 平板；桌面限定下为 P2 |
| 划词浮条「更多」 | 打开同构菜单，锚点为浮条位置 | 浮条归 M-Ed-2，本期预留入口 |
| 命令面板「上下文菜单」 | 以当前选区打开 | 与右键同 id |

**首帧要求**：`pointerdown → 菜单可见 ≤ 150ms`。菜单树在打开前已由 `useEditorCommands` 缓存，打开时不做异步请求。

#### 3.2 定位与翻转

1. 锚点优先取**选区末端** `view.coordsAtPos(to)`；无选区取光标。
2. 默认 `placement = bottom-start`：菜单左上角对齐锚点右下。
3. 空间不足时依次尝试：`bottom-start → top-start → bottom-end → top-end`。
4. 全部方向越界时 clamp 到视口内，保留 8px 边距（不超出 `visualViewport`）。
5. 菜单高度超过视口 80% 时，菜单体内部滚动，分组标题吸顶。
6. 子菜单：默认向右展开；右侧剩余宽度 < 子菜单宽 + 8px 时向左展开，并与父项顶端对齐。
7. 编辑器区域或窗口尺寸变化（`resize`/`scroll`）→ **关闭菜单**（不做重定位，避免跳动）。
8. 二级菜单最多 1 层（角色子菜单、AI 语气子菜单），不出现三级。

#### 3.3 键盘模型

| 键 | 行为 |
| --- | --- |
| `↑` / `↓` | 在**可聚焦项**间循环移动（跳过分隔符与禁用项？见下） |
| `Home` / `End` | 首项 / 末项 |
| `→` | 有子菜单：立即展开并聚焦首项；无子菜单：忽略 |
| `←` | 在子菜单：收起并回到父项；在一级菜单：忽略 |
| `Enter` / `Space` | 执行当前项；有子菜单则展开 |
| `Esc` | 收起子菜单 → 收起一级菜单（见 §3.6 优先级） |
| `Tab` | 关闭菜单并让焦点正常前进（不困住用户） |
| 字符键 | 首字母跳转（仅英文标签，中文标签不启用，避免误触） |

**禁用项参与遍历**：方向键会停在禁用项上并可读到禁用原因（`aria-describedby` 指向原因文本），但不执行。这样用户能知道「为什么不能点」，而不是跳过消失。

**焦点陷阱**：`role="menu"` + roving `tabindex`，焦点进入菜单后不逃逸到页面其他元素；`Tab` 是唯一出口。

#### 3.4 关闭与焦点归还

| 关闭原因 | 行为 | 是否归还焦点 |
| --- | --- | --- |
| 执行动作 | 动作同步启动后关闭 | 是 |
| `Esc` | 逐级关闭 | 是 |
| 点击菜单外 | 关闭 | 否（点到哪算哪） |
| 窗口失焦 `blur` | 关闭 | 否 |
| 编辑器滚动 / 尺寸变化 | 关闭 | 否 |
| 选区被键盘取消（`selectionUpdate` 且塌陷） | 关闭 | 否 |
| 切换页签 / 进入焦点模式 | 关闭 | 否 |

**归还规则**：`view.focus()` 恢复到快照的 `to`；若章节已重载，恢复到最近有效位置并 `notify` 提示「位置已调整」。菜单打开期间**不触发保存状态变化**（不因失焦进入「未保存」假状态）。

#### 3.5 禁用矩阵（按优先级短路）

| 优先级 | 条件 | 影响范围 | 表现 |
| --- | --- | --- | --- |
| 1 | 只读标签页（无写权） | AI 组、注释写操作、格式 | 禁用 + 「当前标签只读」 |
| 2 | 保存状态 = 版本冲突 / 恢复中 | AI 组、注释、格式 | 禁用 + 「先解决冲突」+ 可点击跳转 |
| 3 | 同章节 AI 任务进行中 | AI 组 | 禁用 + 「生成中…」 |
| 4 | 选区 < 4 字符 | 润色、扩写/缩写、改写 | 禁用 + 「请选择更长的片段」 |
| 5 | 选区跨不支持节点 | 格式、部分 AI | 禁用 + 「选区包含不支持的内容」 |
| 6 | 能力未就绪（知识库/推荐/roleMarks） | 对应组 | **不渲染**（C7） |

**无选区变体**：`AI 续写` 与「插入知识摘录」可用；润色/扩写/改写/复制 Markdown/导出选区不渲染；注释组保留「添加评论（空锚点）」。

#### 3.6 Esc 优先级链

```text
浮层（Modal / 抽屉 / 菜单子级）→ 菜单一级 → AI 预览（M-Ed-2）→ 焦点模式
```

任何时刻 `Esc` 只消费最上层的一件事；焦点模式是最后一道，且仅在无浮层时退出。这条链同时约束 M-Ed-2 的预览取消，避免「一次 Esc 关两层」。

#### 3.7 逐项动作细则

| 动作 | 点击后 | 反馈 | 失败/边界 |
| --- | --- | --- | --- |
| 添加评论 | 菜单关闭；选区高亮保留；打开评论输入浮层，锚定快照与 `baseVersion` | 浮层出现 + 提交后评论气泡 | 选区为空时按空锚点策略；提交失败保留草稿 |
| 添加待办 | 菜单关闭；创建待办，标题 = 选区截断 40 字 | Toast「已添加待办」+ 可撤销 3s | 失败 Toast + 重试，不关闭 |
| AI 续写 | M-Ed-1 由 flag 控制，整组不渲染（见 §3.8） | — | — |
| 引用到知识库 | 菜单关闭；打开快速录入，正文预填选区，类型留空待判 | 抽屉/弹层出现 | 抽屉未就绪 → 该项不渲染 |
| 搜索知识库 | 菜单关闭；打开抽屉，`query` = 选区（截断 80 字） | 抽屉打开 + 搜索框获焦 | 同上 |
| 相关推荐 | 菜单关闭；更新 `RecommendContext.selection` | 右栏刷新，触发中显示轻量 loading | 推荐未就绪 → 不渲染 |
| 插入角色名 | 菜单关闭；在快照 `to` 插入显示名，光标置其后 | 无 Toast（正文可见） | 角色名含特殊字符按纯文本插入 |
| 标记角色出场 | 菜单关闭；写锚点（选区或所在段），**不改正文** | Toast「已标记」+ 列表中可见标记 | roleMarks 未就绪 → 不渲染 |
| 剪切 / 复制 | 菜单关闭；原生剪贴板 | 无 Toast | 只读时禁用；复制失败提示 |
| 粘贴 | 菜单关闭；在快照位置粘贴，走分片事务 | 无 Toast | 超大粘贴 > 100KB 显示进度，不阻塞输入 |
| 加粗 / 斜体 | 菜单关闭；对快照范围应用事务 | 即时可见 | Schema 不允许时禁用 |
| 清除格式 | 菜单关闭；同范围 `unsetAllMarks` | 即时可见 | 同上 |
| 复制为 Markdown | 菜单关闭；`editor-schema` 序列化到剪贴板 | Toast「已复制 Markdown」 | 序列化失败回退纯文本 + 提示 |
| 导出选区 | 本期不渲染（P2） | — | — |

**所有写操作统一要求**：动作执行后由保存控制器按既有 `change_id` 合并策略落库；菜单本身不触发额外保存，也不绕过 WAL。

#### 3.8 AI 组在 M-Ed-1 的占位策略

M-Ed-1 **不渲染 AI 组**（feature flag `editor.aiMenu = false`），而不是渲染后禁用。理由：AI 组四项在 M-Ed-1 全部不可用，禁用只会制造「为什么都不让点」的挫败；隐藏则菜单仍完整表达「注释 / 知识角色 / 编辑 / 导出」四组可用能力。

M-Ed-2 打开 flag 时，AI 组插入到「注释」与「知识与角色」之间，菜单顺序与优化方案 §4.3 一致。代码中分组与顺序已定义，flag 只控制可见性，保证两期菜单结构不漂移。

#### 3.9 焦点模式

| 环节 | 细则 |
| --- | --- |
| 进入 | 记录恢复意图 `{left, right}`（是否展开）；根节点加 `is-focus`；左右侧栏 200ms 收起为 48px 条带（非 `display:none`，保留可点入口） |
| 正文 | 限宽 `min(720px, 100% - 96px)` 居中；保留原有行高与段距，不改字号 |
| 顶栏 | 精简为「返回 / 章节名 / 字数」，其余收入溢出菜单 |
| 打字机 | 叠加 `is-typewriter`；当前行固定在视口 40%（可配 35%–50%） |
| 退出 | 再次快捷键、底栏开关、`Esc`；恢复侧栏到意图状态；若期间用户手动开过侧栏，以用户最新操作为准 |
| 状态栏 | 焦点模式下常驻但不显示目标进度以外的次要信息 |
| 记忆 | 记忆上次模式（`editor.mode`），但冷启动默认标准模式 |
| 冲突 | 焦点模式下出现保存冲突：自动退出焦点并定位到冲突提示，不静默降级 |

#### 3.10 工具栏折叠

- 触发：工具栏右侧折叠按钮；默认展开。
- 折叠后保留：撤销/重做、模式切换、字数入口、保存状态（一行 40px）。
- 记忆：`editor.toolbar.collapsed`，作者本机。
- 焦点模式下工具栏默认折叠（不写回用户偏好，退出恢复）。

#### 3.11 底栏字数与目标

| 项 | 细则 |
| --- | --- |
| 字数 | 打开章节即显示；输入后 300ms 防抖更新；切换章节立即重算 |
| 今日新增 | 会话级基线：打开章节时的字数快照为 0 点，只累计正向增量 |
| 目标 | 未设置则不显示进度条；设置入口在状态栏「目标」轻量弹层 |
| 达标 | 进度条满 + 一次轻提示（Toast 3s 或状态栏变色），不弹窗、不抢焦点、不重复提示 |
| 口径 | 计入中文标点，排除空白与换行；与导出口径同源（§4.3） |
| 超大章 | 2 万字以上用增量计算 + 空闲时段校验，避免每次按键全量遍历 |

#### 3.12 窄屏与双开

| 视口 | 行为 |
| --- | --- |
| ≥ 1440 | 左右可同时展开；焦点模式仍可用 |
| 1024–1439 | 左右互斥（沿用布局避让）；菜单不受影响 |
| < 1280 且有抽屉 | 抽屉转遮罩浮层；菜单 z-index 高于遮罩 |
| 任意 | 编辑器宽 ≥ 480px；菜单不得因编辑器变窄而超出视口 |

#### 3.13 P0 增强三项

来源：[选区菜单强化方向](./编辑器-卷ED5-验收与周边.md#part-ed5-sel-dir) §四 P0。三项都不改变 C1–C8 原则，只增强「少点一次、错了能退、找得到」。

##### 结果前置

| 项 | 规则 |
| --- | --- |
| 记忆键 | `editor.cmdParams.<commandId>`，按作者全局，不按作品隔离 |
| 渲染 | 命中记忆时标签带上参数，如「润色（更网文）」「扩写（2×）」；未命中显示中性「润色…」 |
| 子菜单 | 始终保留；打开时高亮当前默认值 |
| 写回 | 用户改选后立即写回记忆；提供「恢复默认」项 |
| 失效 | 参数非法或能力变化时忽略记忆并渲染中性标签 |

##### 撤销条

| 项 | 规则 |
| --- | --- |
| 触发 | 写类动作成功后由命令返回 `UndoToken`（反向操作描述），菜单关闭并显示底部撤销条 |
| 时长 | 3 秒后自动消失；鼠标悬停时暂停计时 |
| 唯一性 | 同一时刻只显示一条；新动作替换旧条并丢弃旧 token |
| 与 Toast | 冲突时撤销条优先，Toast 延后或合并为同一条 |
| 不可撤销 | AI 接受不产生撤销条（走版本回滚）；跨文档已变更时提示「无法撤销，文档已变化」并不强行应用 |
| 执行 | 反向 transaction；执行后撤销条立即消失，不产生新的撤销链 |

##### 菜单内搜索

| 项 | 规则 |
| --- | --- |
| 进入 | 菜单打开后输入任意可打印字符即进入搜索态，顶部出现输入行 |
| 匹配 | 标签、别名、快捷键字母；中文按包含匹配，英文不区分大小写 |
| IME | 组合期间不过滤，`compositionend` 后统一过滤；组合中不关闭菜单 |
| 导航 | 方向键只在匹配项间移动；`Enter` 执行首项 |
| `Esc` | 第一次清空搜索并回到全量菜单，第二次关闭菜单 |
| 无结果 | 显示「无匹配项」+「清空搜索」，不显示空分组骨架 |
| 范围 | 仅匹配**当前可见**的命令（能力缺失与上下文隐藏项不参与） |

---

### 四、状态机

#### 4.1 菜单 FSM

```text
                    ┌──────────────────────────────┐
                    │            closed            │
                    └───▲──────────┬───────────────┘
      Esc/执行/外部点击 │          │ open(anchor, snapshot)
      滚动/失焦/塌陷    │          ▼
                    ┌───┴──────────────────────────┐
                    │            open              │
                    │  activeIndex / focusWithin   │
                    └───┬──────────┬───────────────┘
             → / hover  │          │ Enter/Space
                        ▼          ▼
                 ┌──────────┐  ┌────────────┐
                 │ submenu  │  │ executing  │
                 └────┬─────┘  └─────┬──────┘
          ← / Esc     │              │ 同步完成 / 异步已提交
                      ▼              ▼
                    open           closed
```

| 状态 | 可接受事件 | 副作用 |
| --- | --- | --- |
| `closed` | `open` | 记录快照、计算命令树、定位 |
| `open` | 方向键/Home/End/字符跳转/`→`/`Enter`/`Esc`/外部点击/滚动/`blur`/塌陷 | 更新 `activeIndex`；禁用项可聚焦不执行 |
| `submenu` | `←`/`Esc`/选项执行/父项移出 | 子菜单开合；父项保持高亮 |
| `executing` | 完成 | 立即关闭；异步动作由 `MenuAriaLive` 播报结果 |

**不变量**：`closed` 时 DOM 中不存在菜单节点（不保留 `display:none` 的隐藏菜单，避免焦点与 `aria` 泄漏）。

#### 4.2 定位 FSM（内嵌于 open）

```text
measure → place(bottom-start)
            ├─ fits? → done
            └─ not → top-start → bottom-end → top-end → clamp → done
```

任何一次 `resize`/`scroll` 不进入该循环，直接 `close`（见 §3.2-7），避免抖动。

#### 4.3 工作台模式 FSM

```text
        ┌──────────┐  Ctrl+\ / 开关   ┌──────────┐  Ctrl+Shift+\   ┌─────────────┐
        │ standard │ ───────────────▶ │  focus   │ ──────────────▶ │ typewriter  │
        └──────────┘ ◀─────────────── └──────────┘ ◀────────────── └─────────────┘
             ▲         Esc / 再次快捷键      │        Ctrl+Shift+\        │
             │                              │                            │
             └──────────────────────────────┴────────────────────────────┘
                        Esc（仅当无浮层/菜单/预览）
```

| 迁移 | 前置 | 副作用 |
| --- | --- | --- |
| standard → focus | 无浮层 | 记录恢复意图，加 `is-focus` |
| focus → typewriter | 已在 focus | 加 `is-typewriter`，启用行位跟随 |
| typewriter → focus | — | 移除行位跟随，保留限宽 |
| focus/typewriter → standard | 无浮层 | 按恢复意图还原侧栏；若用户期间手动改过，以最新为准 |
| 任意 → standard（强制） | 保存冲突 | 自动退出并定位冲突提示，不静默 |

#### 4.4 字数/目标 FSM

```text
idle ──docChanged──▶ pending(300ms) ──▶ counting ──▶ idle
                                        └─ 超阈值(2万字) ──▶ incremental ──▶ idle
goal:  unset ──setGoal──▶ active ──reach──▶ reached(轻提示一次) ──edit down/up──▶ active
```

| 状态 | 说明 |
| --- | --- |
| `pending` | 防抖窗口内，状态栏显示上次数值（不显示「计算中」，避免闪烁） |
| `incremental` | 仅增量更新，空闲时段做一次全量校验纠正漂移 |
| `reached` | 只提示一次；字数回落到目标以下再超时才再次提示 |

#### 4.5 工具栏 FSM

```text
expanded ──toggle──▶ collapsed ──toggle──▶ expanded
    ▲                    │
    └── focusModeExit ───┘   （焦点模式默认折叠，不写回偏好）
```

---

### 五、关键时序

#### 5.1 打开菜单

```text
pointerdown(right)
  → plugin.contextmenu: preventDefault
  → 采集 snapshot{from,to,text,baseVersion} + coords
  → EditorContextMenuHost.onRequestMenu(payload)
  → useEditorCommands(ctx).groups   （同步，已缓存）
  → Portal mount → measure → place
  → focus 首个可用项
  → MenuAriaLive: "菜单已打开，共 N 项"
```

#### 5.2 执行写动作

```text
Enter
  → command.run(ctx)  （同步类）
  → close(reason=executed) → view.focus(to)
  → ProseMirror transaction
  → 保存控制器（change_id 合并、WAL）
  → statusBar 保存态：已保存 / 保存中 / 失败（真实）
```

#### 5.3 进入焦点模式

```text
Ctrl+\
  → 检查无浮层
  → restoreIntent = {left: leftOpen, right: rightOpen}
  → root.classList.add('is-focus')
  → CSS transition 200ms（reduced-motion 时 0ms）
  → 编辑器 measure → 居中限宽
  → focus 保持在编辑器，光标位置不变
```

---

### 六、边界清单（实现自检）

- [ ] 菜单在编辑器最后一个字符处右键，仍完整可见
- [ ] 编辑器贴近视口右侧，子菜单向左翻转
- [ ] 菜单打开后滚动鼠标滚轮 → 关闭且不误触动作
- [ ] 菜单打开时按 `Tab` → 关闭并正常前进
- [ ] 焦点在菜单中，窗口失焦再回来 → 菜单不残留
- [ ] 只读标签下右键 → 无 AI/格式项可执行，且原因可读
- [ ] 冲突态右键 → 「先解决冲突」可点击并跳转
- [ ] 选区 3 字符 → 润色禁用且提示可读
- [ ] 无选区右键 → 不出现「复制 Markdown」
- [ ] 中文输入法组合中右键 → 不打断组合，不误取半成品文本
- [ ] `Shift+F10` 后按 `Esc` → 焦点回到原选区
- [ ] 焦点模式进出 3 次 → 侧栏状态不漂移
- [ ] 打字机模式滚轮手动滚动 → 下一次输入才回到行位（不抢滚动）
- [ ] 目标达成只提示一次，继续写不再重复
- [ ] 2 万字章节输入无长任务（主线程单帧 < 16ms）
- [ ] 1024 视口双开 → 编辑器仍 ≥ 480px，菜单不裁切

---

### 七、与后续切片的接口预留

| 预留 | 供谁用 | 形式 |
| --- | --- | --- |
| `editor.aiMenu` feature flag | M-Ed-2 | 控制 AI 组可见性，不改变顺序 |
| `MenuAriaLive` | M-Ed-2 | 预览接受/拒绝结果播报 |
| `Esc` 优先级链中的「预览」位 | M-Ed-2 | 已预留层级，插入即可 |
| `EditorCommand.when` 的能力探测 | M-Ed-4 | 知识/推荐/角色项已按能力隐藏 |
| 装饰层插件入口 | M-Ed-3 | 菜单不直接操作 Decoration |

---

### 八、验收映射

| 细则 | 对应用例 |
| --- | --- |
| §3.1–3.4 打开/定位/键盘/关闭 | TC-ED-MENU-01、02、06、07、08 |
| §3.5 禁用矩阵 | TC-ED-MENU-03、04、05 |
| §3.6 Esc 优先级 | TC-ED-MENU-07、TC-ED-FOCUS-01 |
| §3.7 逐项动作 | TC-ED-MENU-01、TC-ED-KB-01、02、TC-ED-MD-01 |
| §3.9 焦点模式 | TC-ED-FOCUS-01、02、03 |
| §3.10 工具栏折叠 | D11（走查） |
| §3.11 字数与目标 | TC-ED-WC-01、02 |
| §3.12 窄屏 | D24 |
| §3.13 结果前置 | TC-ED-MENU-09 |
| §3.13 撤销条 | TC-ED-MENU-10 |
| §3.13 菜单内搜索 | TC-ED-MENU-11 |

---

### 九、开放问题

| # | 问题 | 建议默认 |
| --- | --- | --- |
| 1 | 禁用项是否参与方向键遍历 | 参与（可读原因），仅不执行 |
| 2 | 菜单打开时滚动是否重定位而非关闭 | 关闭（可预期，避免抖动） |
| 3 | 焦点模式侧栏用条带还是隐藏 | 条带（保留入口，减少退出成本） |
| 4 | 今日新增是否跨会话 | 不跨，会话级 |
| 5 | 字数是否计入英文单词 | 按字符计，与网文习惯一致；英文按字母计 |
| 6 | 目标进度是否显示百分比数字 | 只显示进度条 + 剩余字数 |

---

*本文为 M-Ed-1 交互与前端结构基线；AI 行为见 M-Ed-2，装饰层性能见 M-Ed-3。*


---

## 第三部　M-Ed-1 组件测试用例 {#part-ed1-test}

> 源分册：`写作工作台M-Ed-1组件测试用例.md`（N2；快照 `_archive/editor-cluster/2026-12-21-n2-ED1/`）

### 一、测试策略

| 层级 | 工具 | 覆盖对象 | 是否依赖 DOM |
| --- | --- | --- | --- |
| 纯函数单测 | Vitest | 定位计算、命令树构建、字数、Esc 链、恢复意图 | 否 |
| 组件测试 | Vitest + @testing-library/react + jsdom | 菜单、状态栏、工具栏、面板 | 是（jsdom） |
| 集成测试（jsdom） | 同上 + ProseMirror `EditorState`/`EditorView` | 右键 → 菜单 → 命令 → 事务 | 是 |
| 浏览器 E2E | Playwright | 定位翻转、滚动、视口、FPS | 真实渲染 |

**原则**：能在纯函数层测的，不在组件层测；能断言行为（`aria-disabled`、`onInvoke` 参数）的，不断言实现细节（`className`）；时间相关一律 `vi.useFakeTimers()`，禁止真实 `setTimeout`。

---

### 二、测试替身与夹具

#### 2.1 夹具

```ts
// makeView：构造最小可用的 ProseMirror 视图
export function makeView(doc: Node = defaultDoc, schema = editorSchema): EditorView {
  return new EditorView(document.createElement('div'), {
    state: EditorState.create({ doc, schema }),
  });
}

// makeCtx：构造 EditorCommandContext
export function makeCtx(overrides: Partial<EditorCommandContext> = {}): EditorCommandContext {
  const view = overrides.view ?? makeView();
  const { from, to } = overrides;
  return {
    view, chapterId: 'c1', workId: 'w1',
    from: from ?? 1, to: to ?? 1,
    selectionText: '',
    isReadonly: false,
    saveState: 'saved',
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: false },
    notify: vi.fn(),
    ...overrides,
  } as EditorCommandContext;
}

// 菜单尺寸与视口：显式给值，避免 jsdom 默认 0
export const VIEWPORT = { width: 1440, height: 900 };
export function mockMenuSize(w = 260, h = 380) { /* 注入 useMenuPosition 的 measure 替身 */ }
```

#### 2.2 替身

| 依赖 | 替身 | 说明 |
| --- | --- | --- |
| `navigator.clipboard` | `vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } })` | 断言序列化结果 |
| `requestAnimationFrame` | `vi.stubGlobal('requestAnimationFrame', cb => { cb(0); return 0; })` | 免计时抖动 |
| `ResizeObserver` | 最小桩，`observe/disconnect` 为空 | jsdom 无原生实现 |
| SSE / API | `vi.mock('@/api/editor-ai')` | M-Ed-1 不触发 AI，仅验证「不渲染」 |
| 时间 | `vi.useFakeTimers()` | 子菜单 300ms 延迟、防抖 |

---

### 三、纯函数用例

#### 3.1 定位（`placeMenu` / `useMenuPosition`）

| ID | Given | When | Then |
| --- | --- | --- | --- |
| U-01 | 锚点 (400,300)，菜单 260×380，视口 1440×900 | 计算 | `placement='bottom-start'`，`top=300`，`left=400` |
| U-02 | 锚点 (400,700)（下方仅 200px） | 计算 | `placement='top-start'`，底边贴合锚点上沿 |
| U-03 | 锚点 (1350,300)（右侧仅 90px） | 计算 | `placement='bottom-end'`，右边贴锚点右 |
| U-04 | 锚点 (10,10)，视口 400×300 | 计算 | 上下左右均 clamp，`top>=8`、`left>=8`、`top+h<=292` |
| U-05 | 一级菜单距右边缘 60px，子菜单宽 220 | 计算 | 子菜单 `placement='left'` |
| U-06 | 子菜单向右展开，父项 `top=500` | 计算 | 子菜单 `top=500`（与父项顶端对齐） |
| U-07 | 菜单高 1200 > 视口 900×0.8 | 计算 | 返回 `maxHeight=720`，内部可滚动标记为真 |

#### 3.2 命令树（`buildCommandTree`）

| ID | Given | When | Then |
| --- | --- | --- | --- |
| U-08 | 有 20 字选区，全部能力就绪，`aiMenu=false` | 构建 | 四组存在（注释/知识角色/编辑/导出），**AI 组不存在** |
| U-09 | 无选区 | 构建 | 无「复制为 Markdown」「导出选区」「润色」「扩写」「改写」；有「AI 从此处续写」等允许项 |
| U-10 | `capabilities.knowledge=false` | 构建 | 知识组整体不存在；不产生 `disabled` 项（验证 C7） |
| U-11 | `isReadonly=true` | 构建 | 项目**存在**且 `disabled=true`，`disabledReason` 非空 |
| U-12 | 选区 3 字符 | 构建 | 润色/扩写/改写 `disabled=true` 且 reason 含「更长的片段」 |
| U-13 | `saveState='conflict'` | 构建 | AI 与格式项禁用，reason 含「先解决冲突」 |
| U-14 | 同章节 `aiBusy=true` | 构建 | AI 项禁用，reason 含「生成中」 |
| U-15 | 任一上下文 | 构建 | 每个 `item.id` 全局唯一；`group` 枚举合法；顺序与细则 §3.7 一致 |

#### 3.3 字数（`countCharacters`）

| ID | Given | When | Then |
| --- | --- | --- | --- |
| U-16 | `你好，世界！` | 计数 | `5`（含全角标点，不含空白） |
| U-17 | `"你好 世界\n\t第二段"` | 计数 | 排除空格/换行/制表，得 8 |
| U-18 | `"🎉好"` | 计数 | `2`（按码点，不按 UTF-16 长度 3） |
| U-19 | `"Hello world"` | 计数 | `10`（英文按字母计） |
| U-20 | 空文档 | 计数 | `0`，不抛错 |
| U-21 | 底部栏与导出同时调用 | 两者结果 | 完全相等（同源函数，禁止两套实现） |

#### 3.4 Esc 优先级与恢复意图

| ID | Given | When | Then |
| --- | --- | --- | --- |
| U-22 | 栈 = [focus, menu] | `resolveEscTarget` | 返回 `menu` |
| U-23 | 栈 = [focus] | `resolveEscTarget` | 返回 `focus` |
| U-24 | 栈 = [] | `resolveEscTarget` | 返回 `null`（不拦截浏览器默认） |
| U-25 | 进入前 `{left:true,right:false}` | 退出焦点 | 恢复 `{true,false}` |
| U-26 | 进入前 `{true,false}`，期间用户展开右侧 | 退出焦点 | 恢复 `{true,true}`（以最新操作为准） |
| U-27 | 会话基线 1000 字，当前 1200 | `todayChars` | `200` |
| U-28 | 接 U-27，当前回落到 1100 | `todayChars` | 仍为 `200`（只累计正向增量） |

---

### 四、组件用例

#### 4.1 `MenuSurface` / `MenuItem`

| ID | Given | When | Then |
| --- | --- | --- | --- |
| C-01 | 四组命令 | 渲染 | 组顺序正确，组间有 `role="separator"`，无 AI 组 |
| C-02 | 菜单刚打开 | 渲染完成 | 首个**可用**项 `tabindex=0` 且 `document.activeElement` 为它；其余 `-1` |
| C-03 | 第 2 项为禁用 | 按 `↓` 两次 | 焦点停在禁用项上，`aria-disabled=true`，`aria-describedby` 指向原因节点 |
| C-04 | 菜单有 6 项 | 按 `End` / `Home` | 焦点到末项 / 首项 |
| C-05 | 禁用项 | 点击 / 按 `Enter` | `onInvoke` **未**调用；无异常抛出 |
| C-06 | 项含 `shortcut='C'` | 渲染 | 出现 `<kbd>` 文本 `C`，`aria-keyshortcuts` 存在 |
| C-07 | 父项有 children | 鼠标悬停 299ms | 子菜单**未**出现 |
| C-08 | 同上 | 悬停 300ms | 子菜单出现，焦点不自动进入（鼠标态） |
| C-09 | 同上 | 按 `→` | 子菜单**立即**出现且焦点进入首项（键盘态） |
| C-10 | 子菜单已开 | 按 `←` | 子菜单关闭，焦点回到父项 |
| C-11 | 子菜单已开 | 按 `Esc` | 子菜单关闭，一级菜单仍在 |
| C-12 | 一级菜单开 | 再按 `Esc` | 一级菜单关闭，`onClose('esc')` 被调用一次 |

#### 4.2 `EditorContextMenuPortal`

| ID | Given | When | Then |
| --- | --- | --- | --- |
| C-13 | 菜单打开 | 渲染 | 节点挂在 `document.body` 下，不在编辑器子树内 |
| C-14 | 菜单打开 | `pointerdown` 于菜单外 | 调用 `onClose('outside')` |
| C-15 | 菜单打开 | 触发 `window.blur` | 调用 `onClose('blur')` |
| C-16 | 菜单打开 | 触发 `scroll`（捕获阶段） | 调用 `onClose('scroll')`，且 `onInvoke` 未调用 |
| C-17 | 菜单已关闭 | 查询 DOM | 不存在 `[role="menu"]` 节点（验证不变量） |
| C-18 | 菜单打开 | 按 `Tab` | 菜单关闭，焦点移出，`onClose('tab')` |
| C-19 | 执行某动作 | Enter | `onInvoke(id, snapshot)` 被调用一次，随后自动关闭 |

#### 4.3 `EditorStatusBar`

| ID | Given | When | Then |
| --- | --- | --- | --- |
| C-20 | `chars=1234` | 渲染 | 显示 `1234`；不含「计算中」闪烁文案 |
| C-21 | 未设目标 | 渲染 | 不渲染进度条节点 |
| C-22 | 目标 3000，当前 3000 | 渲染 | 进度条 100%，`notify` 调用一次 |
| C-23 | 接 C-22 | 再输入 10 字并重渲染 | `notify` **仍为 1 次**（只提示一次） |
| C-24 | 目标 3000，回落到 2900 再升到 3100 | 渲染 | 第二次达标再提示一次 |

#### 4.4 `EditorToolbar`

| ID | Given | When | Then |
| --- | --- | --- | --- |
| C-25 | 默认展开 | 渲染 | 展开态：格式按钮 + 模式开关 + 字数入口均可访问 |
| C-26 | 点击折叠 | 渲染 | 仅保留撤销/重做、模式、字数、保存态 4 项 |
| C-27 | 折叠后刷新 | 重新挂载 | 读取 `editor.toolbar.collapsed` 恢复折叠态 |
| C-28 | 进入焦点模式 | 渲染 | 默认折叠，但 **不写** localStorage |
| C-29 | 退出焦点模式 | 渲染 | 恢复用户原偏好（展开态），不继承焦点模式的折叠 |

#### 4.5 `ManuscriptPane` / `useWorkbenchMode`

| ID | Given | When | Then |
| --- | --- | --- | --- |
| C-30 | 标准模式 | 切换 focus | 根节点含 `is-focus`；`restoreIntent` 记录左右状态 |
| C-31 | focus | 切换 typewriter | 同时含 `is-focus` 与 `is-typewriter` |
| C-32 | typewriter | 切回 focus | 移除 `is-typewriter`，保留 `is-focus` |
| C-33 | focus | 按 `Esc` | 回到 standard；无浮层时才生效 |
| C-34 | focus + 菜单打开 | 按 `Esc` | 只关菜单，模式仍为 focus（验证优先级） |
| C-35 | 保存冲突发生 | 渲染 | 自动回到 standard，并调用 `notify('conflict')` |

---

### 五、集成用例（jsdom + ProseMirror）

| ID | Given | When | Then |
| --- | --- | --- | --- |
| I-01 | 视图就绪，选区 5–25 | 在编辑器内派发 `contextmenu` | 菜单出现在 portal；快照 `from=5,to=25`、`text` 与选区一致 |
| I-02 | 菜单打开 | 派发 `scroll` | 菜单关闭；文档未变（`view.state.doc.eq(before)`） |
| I-03 | 菜单打开 | 执行 `edit.bold` | 文档该范围 `strong` 标记存在；菜单关闭；`view.hasFocus()` 为真 |
| I-04 | 选区含中文与标点 | 执行 `export.copyMarkdown` | `clipboard.writeText` 收到与 `editor-schema` 序列化一致的结果 |
| I-05 | 输入法组合中（`compositionstart` 未 `end`） | 派发 `contextmenu` | 不打开菜单（或使用组合前文本），组合不被中断 |
| I-06 | 菜单打开 | 选区塌陷（`setSelection` 到同一点） | 菜单关闭，未执行动作 |
| I-07 | 只读上下文 | 派发 `contextmenu` | 菜单打开但写类项 `aria-disabled=true`；点击不产生事务（`getVersion` 不变） |
| I-08 | 菜单打开 | 点击菜单内按钮 | 事件不冒泡到编辑器，不触发编辑器 `blur` 保存逻辑 |

---

### 六、无障碍断言

| ID | 断言 |
| --- | --- |
| A-01 | 菜单容器 `role="menu"`，项 `role="menuitem"`，分隔符 `role="separator"` |
| A-02 | 打开后 `document.activeElement` 在菜单内；关闭后回到编辑器 |
| A-03 | 每个禁用项有 `aria-disabled="true"` 且 `aria-describedby` 指向可见/可读的原因文本 |
| A-04 | 子菜单 `aria-haspopup="menu"`、`aria-expanded` 随开合变化 |
| A-05 | 动作执行结果经 `aria-live="polite"` 播报（成功与失败各一条） |
| A-06 | 焦点环可见（`focus-visible` 样式存在，jsdom 断言 class 存在即可） |

---

### 七、覆盖矩阵

| 组件 / 模块 | 单元 | 组件 | 集成 | 对应 DoD |
| --- | --- | --- | --- | --- |
| `placeMenu` / `useMenuPosition` | U-01~07 | — | — | D01 |
| `buildCommandTree` | U-08~15 | — | — | D01/D02/D03/D04/D05/D12 |
| `countCharacters` | U-16~21 | C-20 | — | D10 |
| `resolveEscTarget` / 恢复意图 | U-22~26 | C-33/C-34 | — | D08 |
| `todayChars` | U-27~28 | — | — | D10 |
| `MenuSurface` / `MenuItem` | U-15 | C-01~12 | I-03/I-07 | D01/D02/D06 |
| `EditorContextMenuPortal` | — | C-13~19 | I-01/I-02/I-06/I-08 | D06/D07 |
| `EditorStatusBar` | U-16~21 | C-20~24 | — | D10 |
| `EditorToolbar` | — | C-25~29 | — | D11 |
| `ManuscriptPane` / `useWorkbenchMode` | U-22~26 | C-30~35 | — | D08/D09 |
| 命令 id 一致性 | U-15 | — | I-03 | D12 |

---

### 八、不在此层验证的内容

| 内容 | 归属 | 原因 |
| --- | --- | --- |
| 菜单真实像素定位与翻转观感 | E2E（TC-ED-MENU-08） | jsdom 无布局 |
| 滚动关闭的真实滚动容器捕获 | E2E | jsdom `scroll` 不冒泡真实性不足 |
| 2 万字输入帧率、菜单打开 ≤150ms | E2E + 埋点（TC-ED-PERF-01） | 需真实渲染 |
| 1024/1440 无横向滚动、编辑器 ≥480px | E2E（D24） | 需真实视口 |
| 双模式切换后锚点失联 | E2E（TC-ED-MD-01） | 依赖真实转换链路 |
| AI 组行为 | M-Ed-2 | 本期不渲染 |

---

### 九、执行约定

- 文件命名：`place-menu.test.ts`、`editor-commands.test.ts`、`character-count.test.ts`、`esc-chain.test.ts`、`menu-surface.test.tsx`、`context-menu-portal.test.tsx`、`status-bar.test.tsx`、`toolbar.test.tsx`、`manuscript-pane.test.tsx`、`context-menu.integration.test.tsx`。
- 每个用例名格式：`test('<行为>_<场景>')`，与本文 ID 一一对应，便于回溯。
- 断言优先 `getByRole` / `getByText`，避免 `container.querySelector`。
- 所有时间测试用假时钟；禁止 `await sleep(300)`。
- 覆盖率目标：本期新增模块语句覆盖 ≥ 90%，纯函数分支覆盖 ≥ 95%。

---

*本文为 M-Ed-1 组件级测试基线；浏览器验收用例见需求档 TC-ED-* 与交互细则 §八映射。*

