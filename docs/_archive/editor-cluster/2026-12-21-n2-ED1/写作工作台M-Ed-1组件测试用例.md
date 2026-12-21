# 写作工作台 M-Ed-1 · 组件级测试用例

> 版本：v1.0 · 状态：设计稿（2026-11-29）
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：测试设计（组件级 / 单元级）
> 范围：M-Ed-1（选区菜单、焦点模式、底栏字数、工具栏折叠）的组件与纯函数测试
> 上游：[写作工作台 M-Ed-1 交互细则](./写作工作台M-Ed-1交互细则.md)
> 需求基线：[M-Ed-1/2 需求澄清](../04-功能交付档案/M-Ed-1-2-选区菜单与AI内联/01-需求澄清.md)（D01–D12）
> 边界：本文只覆盖**组件与纯函数**层；真实浏览器定位、FPS、跨视口与跨主题归 E2E（TC-ED-* 系列），不在本文。

---

## 一、测试策略

| 层级 | 工具 | 覆盖对象 | 是否依赖 DOM |
| --- | --- | --- | --- |
| 纯函数单测 | Vitest | 定位计算、命令树构建、字数、Esc 链、恢复意图 | 否 |
| 组件测试 | Vitest + @testing-library/react + jsdom | 菜单、状态栏、工具栏、面板 | 是（jsdom） |
| 集成测试（jsdom） | 同上 + ProseMirror `EditorState`/`EditorView` | 右键 → 菜单 → 命令 → 事务 | 是 |
| 浏览器 E2E | Playwright | 定位翻转、滚动、视口、FPS | 真实渲染 |

**原则**：能在纯函数层测的，不在组件层测；能断言行为（`aria-disabled`、`onInvoke` 参数）的，不断言实现细节（`className`）；时间相关一律 `vi.useFakeTimers()`，禁止真实 `setTimeout`。

---

## 二、测试替身与夹具

### 2.1 夹具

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

### 2.2 替身

| 依赖 | 替身 | 说明 |
| --- | --- | --- |
| `navigator.clipboard` | `vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } })` | 断言序列化结果 |
| `requestAnimationFrame` | `vi.stubGlobal('requestAnimationFrame', cb => { cb(0); return 0; })` | 免计时抖动 |
| `ResizeObserver` | 最小桩，`observe/disconnect` 为空 | jsdom 无原生实现 |
| SSE / API | `vi.mock('@/api/editor-ai')` | M-Ed-1 不触发 AI，仅验证「不渲染」 |
| 时间 | `vi.useFakeTimers()` | 子菜单 300ms 延迟、防抖 |

---

## 三、纯函数用例

### 3.1 定位（`placeMenu` / `useMenuPosition`）

| ID | Given | When | Then |
| --- | --- | --- | --- |
| U-01 | 锚点 (400,300)，菜单 260×380，视口 1440×900 | 计算 | `placement='bottom-start'`，`top=300`，`left=400` |
| U-02 | 锚点 (400,700)（下方仅 200px） | 计算 | `placement='top-start'`，底边贴合锚点上沿 |
| U-03 | 锚点 (1350,300)（右侧仅 90px） | 计算 | `placement='bottom-end'`，右边贴锚点右 |
| U-04 | 锚点 (10,10)，视口 400×300 | 计算 | 上下左右均 clamp，`top>=8`、`left>=8`、`top+h<=292` |
| U-05 | 一级菜单距右边缘 60px，子菜单宽 220 | 计算 | 子菜单 `placement='left'` |
| U-06 | 子菜单向右展开，父项 `top=500` | 计算 | 子菜单 `top=500`（与父项顶端对齐） |
| U-07 | 菜单高 1200 > 视口 900×0.8 | 计算 | 返回 `maxHeight=720`，内部可滚动标记为真 |

### 3.2 命令树（`buildCommandTree`）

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

### 3.3 字数（`countCharacters`）

| ID | Given | When | Then |
| --- | --- | --- | --- |
| U-16 | `你好，世界！` | 计数 | `5`（含全角标点，不含空白） |
| U-17 | `"你好 世界\n\t第二段"` | 计数 | 排除空格/换行/制表，得 8 |
| U-18 | `"🎉好"` | 计数 | `2`（按码点，不按 UTF-16 长度 3） |
| U-19 | `"Hello world"` | 计数 | `10`（英文按字母计） |
| U-20 | 空文档 | 计数 | `0`，不抛错 |
| U-21 | 底部栏与导出同时调用 | 两者结果 | 完全相等（同源函数，禁止两套实现） |

### 3.4 Esc 优先级与恢复意图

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

## 四、组件用例

### 4.1 `MenuSurface` / `MenuItem`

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

### 4.2 `EditorContextMenuPortal`

| ID | Given | When | Then |
| --- | --- | --- | --- |
| C-13 | 菜单打开 | 渲染 | 节点挂在 `document.body` 下，不在编辑器子树内 |
| C-14 | 菜单打开 | `pointerdown` 于菜单外 | 调用 `onClose('outside')` |
| C-15 | 菜单打开 | 触发 `window.blur` | 调用 `onClose('blur')` |
| C-16 | 菜单打开 | 触发 `scroll`（捕获阶段） | 调用 `onClose('scroll')`，且 `onInvoke` 未调用 |
| C-17 | 菜单已关闭 | 查询 DOM | 不存在 `[role="menu"]` 节点（验证不变量） |
| C-18 | 菜单打开 | 按 `Tab` | 菜单关闭，焦点移出，`onClose('tab')` |
| C-19 | 执行某动作 | Enter | `onInvoke(id, snapshot)` 被调用一次，随后自动关闭 |

### 4.3 `EditorStatusBar`

| ID | Given | When | Then |
| --- | --- | --- | --- |
| C-20 | `chars=1234` | 渲染 | 显示 `1234`；不含「计算中」闪烁文案 |
| C-21 | 未设目标 | 渲染 | 不渲染进度条节点 |
| C-22 | 目标 3000，当前 3000 | 渲染 | 进度条 100%，`notify` 调用一次 |
| C-23 | 接 C-22 | 再输入 10 字并重渲染 | `notify` **仍为 1 次**（只提示一次） |
| C-24 | 目标 3000，回落到 2900 再升到 3100 | 渲染 | 第二次达标再提示一次 |

### 4.4 `EditorToolbar`

| ID | Given | When | Then |
| --- | --- | --- | --- |
| C-25 | 默认展开 | 渲染 | 展开态：格式按钮 + 模式开关 + 字数入口均可访问 |
| C-26 | 点击折叠 | 渲染 | 仅保留撤销/重做、模式、字数、保存态 4 项 |
| C-27 | 折叠后刷新 | 重新挂载 | 读取 `editor.toolbar.collapsed` 恢复折叠态 |
| C-28 | 进入焦点模式 | 渲染 | 默认折叠，但 **不写** localStorage |
| C-29 | 退出焦点模式 | 渲染 | 恢复用户原偏好（展开态），不继承焦点模式的折叠 |

### 4.5 `ManuscriptPane` / `useWorkbenchMode`

| ID | Given | When | Then |
| --- | --- | --- | --- |
| C-30 | 标准模式 | 切换 focus | 根节点含 `is-focus`；`restoreIntent` 记录左右状态 |
| C-31 | focus | 切换 typewriter | 同时含 `is-focus` 与 `is-typewriter` |
| C-32 | typewriter | 切回 focus | 移除 `is-typewriter`，保留 `is-focus` |
| C-33 | focus | 按 `Esc` | 回到 standard；无浮层时才生效 |
| C-34 | focus + 菜单打开 | 按 `Esc` | 只关菜单，模式仍为 focus（验证优先级） |
| C-35 | 保存冲突发生 | 渲染 | 自动回到 standard，并调用 `notify('conflict')` |

---

## 五、集成用例（jsdom + ProseMirror）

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

## 六、无障碍断言

| ID | 断言 |
| --- | --- |
| A-01 | 菜单容器 `role="menu"`，项 `role="menuitem"`，分隔符 `role="separator"` |
| A-02 | 打开后 `document.activeElement` 在菜单内；关闭后回到编辑器 |
| A-03 | 每个禁用项有 `aria-disabled="true"` 且 `aria-describedby` 指向可见/可读的原因文本 |
| A-04 | 子菜单 `aria-haspopup="menu"`、`aria-expanded` 随开合变化 |
| A-05 | 动作执行结果经 `aria-live="polite"` 播报（成功与失败各一条） |
| A-06 | 焦点环可见（`focus-visible` 样式存在，jsdom 断言 class 存在即可） |

---

## 七、覆盖矩阵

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

## 八、不在此层验证的内容

| 内容 | 归属 | 原因 |
| --- | --- | --- |
| 菜单真实像素定位与翻转观感 | E2E（TC-ED-MENU-08） | jsdom 无布局 |
| 滚动关闭的真实滚动容器捕获 | E2E | jsdom `scroll` 不冒泡真实性不足 |
| 2 万字输入帧率、菜单打开 ≤150ms | E2E + 埋点（TC-ED-PERF-01） | 需真实渲染 |
| 1024/1440 无横向滚动、编辑器 ≥480px | E2E（D24） | 需真实视口 |
| 双模式切换后锚点失联 | E2E（TC-ED-MD-01） | 依赖真实转换链路 |
| AI 组行为 | M-Ed-2 | 本期不渲染 |

---

## 九、执行约定

- 文件命名：`place-menu.test.ts`、`editor-commands.test.ts`、`character-count.test.ts`、`esc-chain.test.ts`、`menu-surface.test.tsx`、`context-menu-portal.test.tsx`、`status-bar.test.tsx`、`toolbar.test.tsx`、`manuscript-pane.test.tsx`、`context-menu.integration.test.tsx`。
- 每个用例名格式：`test('<行为>_<场景>')`，与本文 ID 一一对应，便于回溯。
- 断言优先 `getByRole` / `getByText`，避免 `container.querySelector`。
- 所有时间测试用假时钟；禁止 `await sleep(300)`。
- 覆盖率目标：本期新增模块语句覆盖 ≥ 90%，纯函数分支覆盖 ≥ 95%。

---

*本文为 M-Ed-1 组件级测试基线；浏览器验收用例见需求档 TC-ED-* 与交互细则 §八映射。*
