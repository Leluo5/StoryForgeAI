# 前端规范与 API 约定

> 版本：v1.2 · 状态：生效（2026-12-16）
> 适用范围：前端（static/js/、static/css/、templates/）；写作工作台编辑器快捷键与命令 id 以本文 §七 为默认权威
> 维护：02-技术与架构｜关联：[文档中心](../../README.md)、[分册索引](./README.md)、[M-Ed-4 详细设计](../../01-产品与设计/编辑器-卷ED4-M-Ed-3与4.md#part-ed4-m4)
> 所属：[《开发规范》分册索引](./README.md)｜第 2 / 5 篇
> 上一篇：[01 · 基础约定与后端规范](./01-基础约定与后端规范.md)｜下一篇：[03 · Git 与文档规范](./03-Git与文档规范.md)
> 变更（v1.2）：新增 §七 写作工作台编辑器快捷键与命令注册约定。

> **现网状态（2026-12-27）**：**部分有效**。新 UI 以 React + [UI设计规范](../../01-产品与设计/UI设计规范.md) 为准；文中「原生 JS、无构建链」已过时。§七 命令/快捷键若与编辑器卷冲突，以卷 + 实现为准。索引见 [README v2](./README.md)。

---

## 一、技术形态说明

StoryForgeAI 前端为 **原生 JavaScript + CSS + HTML**（无构建链、无 TypeScript、无框架）。所有规范基于该形态，不得引入需要构建步骤的依赖（见 [05-依赖与模块规范](./05-依赖与模块规范.md)）。

---

## 二、JavaScript 规范

### 2.1 编码风格

| 规则 | 正确示例 | 错误示例 |
|------|---------|---------|
| 声明 | `const` / `let`（禁 `var`） | `var x = 1` |
| 命名（函数/变量） | `camelCase`：`renderWorkList()` | `render_work_list`、`RenderWorkList` |
| 命名（类/构造器） | `PascalCase`：`KnowledgeStorePanel` | `knowledgeStorePanel` |
| 命名（常量） | `UPPER_SNAKE_CASE`：`API_BASE` | `apiBase` |
| 字符串 | 单引号 `'`（或统一模板串） | 混用 |
| 分号 | 每语句末尾加分号 | 省略 |
| 缩进 | 2 空格（禁 Tab） | 4 空格 |
| 相等比较 | `===` / `!==`（禁 `==`） | `if (a == b)` |
| 严格模式 | 文件顶部 `'use strict';` | 缺失 |

### 2.2 DOM 与安全

- **禁止 `innerHTML` 直接拼接用户/外部数据**（XSS 风险）。必须用 `textContent` 赋值，或经 `DOMParser`/转义函数。
- 动态节点：用 `document.createElement` + `textContent`。
- 事件绑定：`addEventListener`，禁止内联 `onclick="..."`。
- 避免 `eval` / `new Function` / `document.write`。

```javascript
// ✅ 推荐：安全渲染
const li = document.createElement('li');
li.textContent = item.title;  // 不解析 HTML
listEl.appendChild(li);

// ❌ 禁止：XSS 风险
listEl.innerHTML = item.title;
```

### 2.3 状态管理

- 全局状态收敛到单一入口（如 `window.AppState` 或模块内 state 对象），禁止散落全局变量。
- 跨组件共享状态通过**事件/回调**传递，禁止直接改对方 DOM。
- 状态变更后统一调用 `render()`，避免多处手动改 DOM 造成不一致。

---

## 三、API 封装约定

### 3.1 统一请求封装

前端统一走 `fetch` 封装（如 `apiRequest(path, options)`），禁止散落裸 `fetch`：

| 约定 | 说明 |
|------|------|
| 方法 | `GET` / `POST` / `PUT` / `DELETE` |
| 请求头 | `Content-Type: application/json`（body 为对象时） |
| 响应解析 | 统一解包 `{code, data, message}`；`code !== 0` 视为业务失败 |
| 错误处理 | 网络异常/HTTP 非 2xx 统一抛 `ApiError`；UI 层 `showToast(message)` |
| 超时 | 用 `AbortController` 设置超时（默认 10s，大文件可延长） |
| 取消 | 页面卸载/重复请求时 `abort()` 避免竞态 |

```javascript
// ✅ 推荐：统一封装
async function apiRequest(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (json.code !== 0) throw new ApiError(json.message, json.code);
  return json.data;
}
```

### 3.2 路径约定

- 前端 API 路径一律以 `/api/` 开头，与后端蓝图 `url_prefix` 一致（如 `/api/knowledge/...`）。
- 不得硬编码完整后端地址（除开发代理配置）；用相对路径或 `API_BASE` 常量。

### 3.3 SSE 消费

- 使用 `EventSource` 或 `fetch` + `ReadableStream` 消费流式接口（见 [01-基础约定与后端规范](./01-基础约定与后端规范.md#35-sse-流式接口约定)）。
- 必须监听 `error`/`close` 事件，断线重连策略由组件决定。
- 收到 `done` 事件后关闭连接并清理状态。

---

## 四、CSS 规范

| 规则 | 正确示例 | 错误示例 |
|------|---------|---------|
| 类命名 | BEM 风格 `block__element--modifier` | `style1`、`.red` |
| ID 选择器 | 仅限单例布局，不用于样式复用 | 频繁用 `#id` 选择器 |
| 单位 | 优先 `px`（固定）/ `rem`（响应式） | 混杂无规则 |
| 颜色 | 统一用 CSS 变量（`:root` 定义） | 散落十六进制字面量 |
| 布局 | 优先 flex/grid | 滥用 float |
| 层级 | 用 `z-index` 分级（0/10/100/1000） | 随意设大数 |

### 4.1 CSS 变量定义（:root）

```css
:root {
  --color-primary: #4f8cff;
  --color-danger: #e5484d;
  --radius-md: 8px;
  --spacing-md: 16px;
}
```

---

## 五、HTML / 模板规范

- 语义化标签优先（`<button>`、`<section>`、`<nav>`），避免滥用 `<div>`。
- 表单控件必须带 `label`（`for` 关联）或 `aria-label`。
- 所有交互元素需有 `type`（`type="button"` 防止误提交）。
- 页面模板统一由 `templates/` 下 Jinja2 渲染，动态内容由 JS 挂载到 `id` 容器。
- 避免内联样式（`style="..."`），用 class + CSS 文件。

---

## 六、模块化前端组件约定

> 【来源】参照 `knowledge_panel.js` 的 `StoryForgeKnowledgeMarkdownIO`（IIFE + `mount`/`createButton`）模式。

| 约定 | 说明 |
|------|------|
| 封装 | 每个功能组件用一个 **IIFE** 包裹，挂到 `window`（如 `window.StoryForgeKnowledgeMarkdownIO`），避免污染全局 |
| 暴露接口 | `mount({ apiBase, onClose })` / `createButton({ mountEl, apiBase })` |
| 依赖 | 组件不直接 `fetch`，统一走 `apiRequest` 封装；`apiBase` 由调用方注入 |
| 生命周期 | `mount` 创建 DOM 并绑定事件；`onClose` 回调清理监听器 |
| 样式 | 组件样式写入对应 CSS 文件，类名带组件前缀（如 `kb-mdio-*`） |
| 事件 | 内部事件不冒泡到全局，避免影响其他组件 |

---

## 七、写作工作台编辑器：快捷键与命令（默认权威）

> 产品来源：[写作工作台正文编辑器M-Ed-4详细设计](../../01-产品与设计/编辑器-卷ED4-M-Ed-3与4.md#part-ed4-m4)。
> **默认绑定与 `EditorCommand.id` 以本节为准**；产品文档只引用，避免双源改表。用户覆盖存设置键 `editor.keybindings`。

### 7.0 适用范围

| 范围 | 说明 |
|------|------|
| **命令 id / 默认快捷键 / 覆盖键名** | 全产品统一，本节为权威 |
| **写作工作台（推荐实现）** | Monorepo 工作台前端（如 `apps/web` + ProseMirror）按本节注册 keymap 与 `command.run`；**不要求**使用本文 §六 的 IIFE/`static/js` 封装形态 |
| **经典页（static/js）** | 若将来在经典页暴露同类能力，仅复用 **command id 字符串**，封装仍遵 §一～§六 |

本文 §一「无构建链 / 无 TypeScript」描述的是经典前端形态，**不限制**工作台技术栈；工作台以工作台工程规范与 ProseMirror 实践为准。

### 7.1 修饰键

| 记号 | Windows / Linux | macOS |
|------|-----------------|-------|
| `Mod` | `Ctrl` | `Cmd` |
| `Alt` | `Alt` | `Option` |
| `Shift` | `Shift` | `Shift` |

实现层快捷键字符串优先使用 `Mod-` 前缀（与 ProseMirror keymap 习惯一致），展示文案按平台替换。

### 7.2 默认快捷键表

| 动作 | 默认快捷键 | Command id | 备注 |
|------|------------|------------|------|
| 焦点模式 | `Mod-\\` | `view.toggleFocus` | 反斜杠 |
| 打字机 | `Mod-Shift-\\` | `view.toggleTypewriter` | 隐含进入焦点布局 |
| 添加评论 | `Mod-Alt-m` | `annotate.comment` | |
| AI 润色选区 | `Mod-Shift-i` | `ai.polish` | 与右键同源；部分浏览器占 `Ctrl+Shift+I`，见 §7.4 |
| 命令面板 | `Mod-k` | `app.commandPalette` | 应用内优先 |
| 上下文菜单 | `Shift-F10` | `app.contextMenu` | 无选区时对插入点 |
| 搜索知识库（选区） | （无默认键，命令面板/右键） | `knowledge.searchSelection` | |
| 相关推荐（选区） | （无默认键，命令面板/右键） | `recommend.refreshSelection` | 不抢编辑器焦点 |
| 撤销 / 重做 | 系统/编辑器默认 | `edit.undo` / `edit.redo` | 不在此覆盖浏览器习惯 unless 必要 |

### 7.3 注册约定

```text
keybindingRegistry = {
  defaults:  // 本节表
  overrides: // 用户 settings.editor.keybindings: { [commandId]: chord | null }
}

解析优先级：overrides[commandId] 若为 null → 禁用；若为字符串 → 用覆盖；否则 defaults。
```

- 所有入口（工具栏、右键、快捷键、命令面板）必须调用同一 `command.run(id, ctx)`。
- `ctx` 至少包含：`canWrite`、`selection`、`chapterId`、`view`（若有）。
- 无写权时写类命令 `disabled`，快捷键不执行副作用。

### 7.4 冲突与可配置

| 快捷键 | 常见冲突 | 处理 |
|--------|----------|------|
| `Mod-k` | 浏览器扩展/搜索 | 编辑器聚焦时拦截；设置可改 |
| `Mod-Shift-i` | Chrome 开发者工具（Windows） | 文档提示；默认保留创作键，用户可改 |
| `Mod-\\` | 较少 | 可配置 |

### 7.5 与 API 的关系

- 快捷键本身无独立 HTTP 接口。
- 章节目标字数等元数据见 [接口契约 · 写作工作台章节元数据](../接口契约.md)（`target_word_count`）。
