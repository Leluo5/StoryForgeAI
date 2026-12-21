# 写作工作台正文编辑器 M-Ed-1 详细设计

> 版本：v1.0 · 状态：设计稿（2026-12-16）  
> 项目：StoryForgeAI —— 专业小说 AI 写作软件  
> 类型：产品 / 交互 / 组件 / 状态机设计  
> 关联：  
> - [写作工作台正文编辑器优化方案](./写作工作台正文编辑器优化方案.md)（总方案 · 切片定义）  
> - [全栈 AI 小说写作工作台总设计](../superpowers/specs/2026-11-15-writing-workbench-system-design.md)  
> - [UI设计规范](./UI设计规范.md)  
> - [知识库工作台抽屉设计-方案D](./知识库工作台抽屉设计-方案D.md)  
> - [工作台推荐与知识库抽屉布局避让](./工作台推荐与知识库抽屉布局避让.md)  
> - [工作台智能推荐优化方案](./工作台智能推荐优化方案.md)（RecommendContext.selection）  
> 权威口径：落地优化方案中的 **M-Ed-1**：选区右键菜单完整结构与可执行的注释/编辑/导出/知识搜索、焦点模式基线、底栏字数与保存状态、统一 `EditorCommand` 注册。AI 执行与内联预览属 **M-Ed-2**；长文装饰层性能属 **M-Ed-3**。

---

## 一、范围与成功标准

### 1.1 范围内（M-Ed-1）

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

### 1.2 非范围

| 项 | 归属 |
|----|------|
| AI 续写/润色执行、InlineAIPreview、修订接受 | M-Ed-2 |
| 划词浮条默认开启、GenerationExtras 入菜单 | M-Ed-2 / 设置项 |
| 打字机滚动、章节目标字数进度条 | M-Ed-4 |
| 装饰层视口化、角色子菜单虚拟列表 | M-Ed-3 |
| 改变 WAL / 修订 / 评论数据模型 | 沿用 M1/M2 |

### 1.3 成功标准（摘要）

- 有选区右键可见五组结构；无选区时 AI 改写类与「复制选区」类正确隐藏/禁用。  
- 添加评论走既有划词评论锚点；只读/冲突时写类与 AI 占位禁用。  
- 「搜索知识库（用选区）」打开左侧抽屉且搜索框为选区文本（合理截断）。  
- 焦点模式进入/退出后侧栏意图可恢复；编辑器最小宽约束不破（≥480px 规则仍由布局层保证）。  
- 底栏字数与保存状态与真实持久化一致，不用固定延时假装成功。  
- 菜单全键盘可操作；`prefers-reduced-motion` 下无位移动画。

---

## 二、组件树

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

## 三、EditorCommand 契约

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

### 3.1 注册表（M-Ed-1 落地项）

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

## 四、选区右键菜单交互

### 4.1 打开

| 触发 | 处理 |
|------|------|
| `contextmenu`（编辑器内容区） | `preventDefault`；根据 pointer 与选区算 fixed 坐标 |
| `Shift+F10` 或上下文键 | 在选区末端或光标处打开 |
| 触控长按 | 同右键（与浏览器竞争时以编辑器区域为准） |

定位：优先选区末端下方 4px；若溢出视口则翻转到上方/左收紧。z-index 高于正文装饰、低于模态。

### 4.2 关闭

- 点击菜单外、Esc、执行无 submenu 的项成功后、选区被键盘取消导致 ctx 失效时。  
- 打开 submenu 时不关闭根菜单。

### 4.3 状态机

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

### 4.4 分组渲染顺序

固定：`annotate` → `ai` → `knowledge` → `role` → `edit` → `export`。  
组内无任何 `when` 为真的项则整组不渲染，且不渲染该组前的多余 separator。

### 4.5 与浏览器原生菜单

- 编辑器 `ProseMirror` 根节点 `onContextMenu` 默认 `preventDefault`。  
- 用户设置 `editor.useSystemContextMenu = true` 时不拦截（逃生门）。  
- 设置项文案：使用浏览器原生菜单（将失去创作快捷动作）。

---

## 五、焦点模式基线

### 5.1 行为

| 项目 | 标准模式 | 焦点模式 |
|------|----------|----------|
| 左知识库抽屉 | 用户意图 | 强制收起到条带或关闭（记 `leftWasExpanded`） |
| 右推荐/上下文 | 用户意图 | 收为条带或关闭（记 `rightWasExpanded`） |
| 正文 | flex 填满 | 水平居中，`max-width: 40em`（可 token 化 36–42em） |
| 顶栏 | 完整 | 可保持；非错误 toast 降频 |
| 工具栏 | 用户折叠状态 | 默认可继续折叠，不强制藏 |

### 5.2 切换

- UI：`EditorStatusBar` 开关；工具栏图标；快捷键建议 `Ctrl+\\`（可配置）。  
- 进入：快照侧栏展开意图 → 收侧栏 → 加 body class / data 属性 `data-focus-mode=true`。  
- 退出：恢复快照意图；若当前视口宽不足以同时展开，走既有布局避让（编辑器 ≥480px 优先）。  
- Esc：若无菜单/模态打开，则退出焦点模式（与菜单 Esc 分层：先关菜单再退焦点）。

### 5.3 FocusModeController 伪代码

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

## 六、底栏字数与保存状态

### 6.1 字数

| 指标 | 口径（M-Ed-1 默认） |
|------|---------------------|
| 本章字数 | 规范化纯文本字符数：**计入**中文与中文标点；**不计入**纯空白（空格/换行/制表）。与导出统计同一函数 `countChapterChars(doc)` |
| 展示 | `本章 12,345 字`；变化防抖 200ms 以免每键重算 |

全文/今日新增可在底栏用次要样式预留，M-Ed-1 可不实现今日会话计数。

### 6.2 保存状态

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

## 七、知识搜索与推荐信号（轻量）

### 7.1 `knowledge.search`

1. `query = selectionText.trim().slice(0, 200)`  
2. 派发工作台事件或调用既有抽屉 API：`openKnowledgeDrawer({ scope: 'work' | 'last', query })`  
3. 若左抽屉因焦点模式收起，先临时展开抽屉（不退出焦点也可，产品偏好：**搜索时允许展开左抽屉**，关闭后若仍在焦点模式则再收起）。

### 7.2 `knowledge.recommend`

1. 更新 `RecommendContext.selection = { text, from, to, chapterId }`  
2. 触发推荐刷新（沿用防抖）  
3. 若右栏为条带，展开为 dock（宽度不足则 overlay，避让规则不变）

### 7.3 `knowledge.quote`

打开快速录入/新建条目面板，预填 `body` 或 `content` = 选区文本，来源带 `chapterId` + 可选字符偏移（若字段已有）。

---

## 八、与既有模块衔接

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

## 九、快捷键（M-Ed-1）

| 动作 | 默认 |
|------|------|
| 上下文菜单 | `Shift+F10` |
| 焦点模式切换 | `Ctrl+\\` |
| 添加评论 | `Ctrl+Alt+M` |
| 加粗 / 斜体 | `Ctrl+B` / `Ctrl+I` |
| 命令面板 | `Ctrl+K`（既有） |

冲突以可配置层覆盖；文档列出默认即可。

---

## 十、验收映射

详见 [写作工作台正文编辑器验收用例](./写作工作台正文编辑器验收用例.md) 中 **TC-ED-MENU-***、**TC-ED-FOCUS-***、**TC-ED-STATUS-***、**TC-ED-KB-***（M-Ed-1 子集）。  
AI 执行类 TC-ED-AI-* 归 M-Ed-2，本切片仅验收禁用与占位行为。

---

## 十一、实现任务拆分（建议）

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

## 十二、开放与后续

- 角色子菜单过长：M-Ed-1 可 Top 20 + 搜索框占位；虚拟列表 M-Ed-3。  
- AI 项展示但禁用 vs 隐藏：默认 **展示并 disabled**，避免用户以为没有 AI 入口。  
- 空选区评论：与评论产品确认；若必须非空选区，则 empty 时禁用并 `disabledReason`。
