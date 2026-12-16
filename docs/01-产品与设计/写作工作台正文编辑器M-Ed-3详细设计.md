# 写作工作台正文编辑器 M-Ed-3 详细设计（长文性能与装饰层）

> 版本：v1.0 · 状态：设计稿（2026-12-16）  
> 项目：StoryForgeAI —— 专业小说 AI 写作软件  
> 类型：产品 / 性能 / 编辑器插件设计  
> 关联：  
> - [写作工作台正文编辑器优化方案](./写作工作台正文编辑器优化方案.md)（§九 长文性能）  
> - [写作工作台正文编辑器M-Ed-1详细设计](./写作工作台正文编辑器M-Ed-1详细设计.md)（角色子菜单）  
> - [写作工作台正文编辑器M-Ed-2详细设计](./写作工作台正文编辑器M-Ed-2详细设计.md)（InlineAI 预览装饰）  
> - [写作工作台正文编辑器验收用例](./写作工作台正文编辑器验收用例.md)  
> - M3c-2 角色版图技术方案（roleMarks 装饰层、扫描预算）  
> 权威口径：落地 **M-Ed-3**——万字级章节下 **滚动 / 输入 / 装饰** 可感知流畅；装饰 **不入 doc**；超出预算时 **可测降级** 而非卡死。不改变 ProseMirror JSON 唯一正文源，不改变 AI 待审修订原则。

---

## 〇、问题陈述

M1/M2/M3c-2 已具备：

- 双模式编辑 + WAL；  
- 评论锚点、roleMarks（`Decoration.node` + widget）；  
- M-Ed-2 规划的 InlineAI 预览装饰。

长章 + 多装饰叠加时的典型成本：

| 成本点 | 现象 |
|--------|------|
| 全量重算 decorations | 每次 doc 变更或滚动后主线程尖峰 |
| 全量 widget DOM | 节点数随锚点线性涨，滚动掉帧 |
| 角色子菜单一次挂载全部角色 | 打开右键卡顿 |
| 无预算降级 | 极端章直接不可用 |

M-Ed-3 目标：把装饰从「整章永远全量」改为 **视口 + 缓冲的增量策略**，并规定降级阶梯与测量方式。

---

## 一、范围与成功标准

### 1.1 范围内

| # | 能力 | 说明 |
|---|------|------|
| 1 | 装饰层视口化 | roleMarks / 评论高亮 /（可选）其它只读装饰按可见区计算 |
| 2 | 滚动与输入路径优化 | 滚动防抖/rAF 合并；输入路径避免全章扫描 |
| 3 | 角色子菜单虚拟列表 | 右键 @角色 大量角色时可滚可搜 |
| 4 | 性能降级阶梯 | 超阈值自动降级，可提示「性能模式」 |
| 5 | 测量与验收 | 2 万字章 + 锚点场景的可重复基准 |

### 1.2 非范围

| 项 | 归属 |
|----|------|
| AI 内联逻辑与 accept | M-Ed-2（预览装饰可复用视口框架） |
| 打字机 / 目标字数 | M-Ed-4 |
| 改写 roleMarks 业务语义 / 归档规则 | M3c-2 |
| 服务端分页存正文 | 非目标；仍整章 doc |
| 多人实时 OT | 非目标 |

### 1.3 成功标准（摘要）

1. **2 万字**章节（中文为主），注释级锚点约 **100～300** 量级：滚动过程可接受（目标体感 60fps，最低 30fps 不假死）。  
2. 连续输入：装饰重算不阻塞上屏到「可感知卡键」。  
3. 装饰集合变化时：**不入 `doc`**，不触发保存。  
4. 超阈值触发降级：至少能关掉 widget 标签、保留轻量背景，编辑仍可用。  
5. 角色数 ≥ 100 时，@角色 子菜单打开 &lt; 100ms 量级可交互（虚拟列表）。

---

## 二、装饰体系架构

### 2.1 分层

```text
ManuscriptEditor
├── doc (ProseMirror)                 // 唯一正文
├── Plugin: viewportTracker           // 可见 range + scroll 版本号
├── Plugin: decorationOrchestrator    // 合并多源 Decoration
│     ├── source: roleMarks
│     ├── source: commentAnchors
│     ├── source: inlineAIPreview     // M-Ed-2，通常 1 处，可始终全量
│     └── source: selectionHints      // 可选
└── DOM
```

**原则**：

- 各 source 输出 `DecorationSet` 或 `Decoration[]` + 优先级；  
- Orchestrator **映射到视口**后 `DecorationSet.create`；  
- InlineAI 预览（用户正在操作）**优先不裁剪**，避免预览条丢。

### 2.2 视口模型

```ts
type ViewportRange = {
  from: number;  // doc 位置
  to: number;
  version: number; // 每次滚动/resize +1
};

// 缓冲：可见区向上下各扩展 N 屏或固定字符/节点预算
type ViewportPolicy = {
  screenMargin: number;     // 默认 1.0～1.5 屏
  maxNodesInBuffer: number; // 安全上限，防止超大屏
};
```

获取可见范围：

- 优先 `view.posAtCoords` 对编辑器客户区顶/底取样；  
- 降级：用 `view.dom` scrollTop 与已知段落高度估算（精度差时宁大勿小）。

### 2.3 重算触发

| 事件 | 行为 |
|------|------|
| scroll / resize | rAF 合并 → 更新 ViewportRange → 若 range 相对上次漂移超过阈值再重算装饰 |
| doc 变更 | 映射旧装饰；**脏区**与视口求交后再精算 source |
| roleMarks / 评论 props 变更 | 标记 source dirty，下一帧重算 |
| setProps 装饰 | 仅替换 decorations meta，不 `EditorState` 整树重建 |

**输入路径**：单次输入只使「变更映射」走 PM 原生 Mapping；全源重扫最多每帧一次，禁止每次 keydown 全章 role 名扫描（M3c-2 扫描应在 idle/批任务，与绘制分离——已有「批间让出事件循环」口径时保持）。

---

## 三、分 source 策略

### 3.1 roleMarks（M3c-2）

| 项 | M-Ed-3 要求 |
|----|-------------|
| 数据 | 仍为 `{ pid, label }[]` 等，不入 doc |
| 定位 | pid → 段落 pos；建 **pid→pos 缓存**，doc 变更时按 mapping 更新或局部失效 |
| 绘制 | 仅 viewport 缓冲内的段落生成 `node`/`widget` 装饰 |
| 全章数量大 | widget（标签文字）可降级为仅 class 背景色 |

缓存失效：

```text
onDocChange(tr):
  if tr.docChanged:
    map pidIndex through tr.mapping
    invalidate positions for mapped-through ranges
```

### 3.2 评论锚点高亮

- 数据在评论模块；编辑器只收「当前章锚点列表」。  
- 同样按 from/to 与视口求交；屏幕外不建 inline decoration。  
- 失联（orphaned）锚点：不参与视口绘制或单独弱提示入口（列表侧），避免无效装饰。

### 3.3 InlineAI 预览（M-Ed-2）

- 通常单区间：`alwaysInclude = true`，不参与裁剪。  
- 与 orchestrator 合并时优先级最高（z 序/后添加策略按实现约定）。

### 3.4 不做什么

- 不把装饰写进协作 step；  
- 不用 `contenteditable=false` 大块 widget 插入正文流导致选区诡异（widget 侧性与 PM 推荐实践一致）。

---

## 四、滚动与长章

### 4.1 滚动管道

```text
scroll event
  → schedule rAF (trailing)
  → read DOM geometry once per frame
  → update viewport.version
  → if expanded range changed beyond hysteresis: rebuild decorations
```

**滞后（hysteresis）**：缓冲区边缘内滚动不重建，减少抖振。

### 4.2 长文档本身

ProseMirror 默认整 doc 在内存：M-Ed-3 **不**做章节内虚拟文档。措施：

| 手段 | 说明 |
|------|------|
| 避免多余 state 拷贝 | 插件 state 用精简结构 |
| 昂贵计算改 idle | `requestIdleCallback` 或分片 |
| CSS | 含装饰的 class 避免强制布局抖动（少读 layout） |
| 测量 | 见 §七，不在 UI 默认展示 |

2 万字量级以当前网文单章为主场景；整本连载靠分章而非单 doc 百万字。

### 4.3 与打字机模式（M-Ed-4 预留）

打字机频繁 scroll 居中时：viewport 更新更勤，但 hysteresis 与 rAF 合并仍然适用；M-Ed-3 实现时不要写死「仅用户滚轮才更新」。

---

## 五、角色子菜单虚拟列表

### 5.1 问题

M-Ed-1：`role.mention` 子菜单列出本作品角色。角色 100+ 时一次挂载全部 `MenuItem` 昂贵。

### 5.2 方案

```text
RoleMentionSubmenu
├── SearchInput（本地 filter，防抖 100ms）
├── VirtualList（固定行高 32～36px，overscan 5）
│     └── row: 名 + 可选颜色点
└── Footer: 「打开角色版图」
```

| 项 | 约定 |
|----|------|
| 初始窗口 | 首屏约 15～20 项 |
| 数据源 | 作品角色列表 API 缓存；打开菜单时不阻塞在全量详情 |
| 无障碍 | 虚拟列表仍支持方向键：维护 `activeIndex` 与 scrollToIndex |
| 降级 | 虚拟列表失败时截断 Top 50 + 搜索 |

---

## 六、性能降级阶梯

当监测到超预算时（§七），由 `PerformanceGuard` 升阶；用户可在设置中强制「性能模式」。

| 阶 | 名称 | 行为 |
|----|------|------|
| 0 | 正常 | 视口装饰 + widget 标签 |
| 1 | 轻量装饰 | 关闭 role/comment **widget 文字**，保留背景 class |
| 2 | 最小装饰 | 仅选区/InlineAI；隐藏 roleMarks 与评论高亮 |
| 3 | 性能模式提示 | 提示锚点过多/章过长；建议分章；仍可编辑 |

**升阶条件（可配置，默认建议）**：

- 单次装饰重算 &gt; 12ms（P95 滑动窗口）；或  
- 视口内 decoration 数 &gt; 200；或  
- 全章锚点 &gt; 500。

**降阶**：连续 N 帧低于阈值后降一阶，避免抖动。

降级 **不得** 改变 doc，不得丢失服务端锚点数据；仅影响绘制。

---

## 七、测量与基准

### 7.1 指标

| 指标 | 采集 |
|------|------|
| `deco_rebuild_ms` | orchestrator 重算耗时 |
| `scroll_frames_over_16ms` | 滚动会话内长帧计数（可选） |
| `deco_count_viewport` | 当前装饰数 |
| `input_to_paint` | 可选 Performance marks |

仅 debug / 基准开关开启时上报或打日志；默认生产关闭。

### 7.2 基准场景（验收）

| 场景 ID | 内容 |
|---------|------|
| PERF-A | 2 万字，无额外锚点，连续滚动 |
| PERF-B | 2 万字，200 条 roleMarks，滚动 + 输入 |
| PERF-C | 500 锚点，观察升阶至 1/2 |
| PERF-D | 100 角色打开 @ 子菜单 |

人工 + 可选 Playwright 滚动脚本；CI 可用轻量阈值（不强制 60fps 机房）。

---

## 八、组件与模块

| 模块 | 职责 |
|------|------|
| `viewportTracker` | Plugin：维护 ViewportRange |
| `decorationOrchestrator` | 合并 sources + 裁剪 |
| `roleMarksDecorationSource` | pid 缓存 + 视口过滤 |
| `commentDecorationSource` | 锚点过滤 |
| `performanceGuard` | 升/降阶 |
| `RoleMentionVirtualMenu` | 虚拟列表 UI |
| `useEditorPerfFlags` | 设置：强制性能模式 |

---

## 九、与既有模块衔接

| 模块 | 衔接 |
|------|------|
| M3c-2 roleMarks | 数据协议不变；绘制改为视口过滤 + 缓存 |
| M2 评论 | 高亮走 comment source |
| M-Ed-2 InlineAI | alwaysInclude |
| M-Ed-1 菜单 | 角色子菜单换虚拟列表 |
| 保存/WAL | 装饰不产生 doc 事务 |
| 布局避让 | 无直接耦合 |

---

## 十、风险

| 风险 | 缓解 |
|------|------|
| 视口估算不准导致空白 | 缓冲加大；宁多画勿漏 |
| 滚动时装饰闪烁 | hysteresis；同帧读写几何 |
| pid 缓存错误 | doc 变更整表校验抽样；测试覆盖 mapping |
| 降级后用户以为功能丢了 | 明确 toast/设置项「性能模式：已隐藏部分标记」 |

---

## 十一、实现任务建议

| 序号 | 任务 |
|------|------|
| T1 | viewportTracker + 单测（pos 范围） |
| T2 | decorationOrchestrator + 多 source 合并 |
| T3 | roleMarks 缓存与视口过滤 |
| T4 | 评论高亮接入同一管道 |
| T5 | PerformanceGuard 阶梯 |
| T6 | RoleMention 虚拟列表 |
| T7 | PERF-A/B/C/D 基准与 TC-ED-PERF 补全 |
| T8 | 设置项与文案 |

---

## 十二、验收映射

见验收用例 **TC-ED-PERF-01/02** 及本节扩展：

| ID | 要点 |
|----|------|
| TC-ED-PERF-01 | 2 万字 + 锚点滚动可接受 |
| TC-ED-PERF-02 | 超阈值触发降级，仍可编辑 |
| TC-ED-PERF-03 | 装饰变更不触发保存 / 无 doc 事务 |
| TC-ED-PERF-04 | 100 角色子菜单可滚动搜索 |
| TC-ED-PERF-05 | InlineAI 预览在裁剪开启时仍可见 |

---

## 十三、开放问题

1. 评论侧栏与编辑器高亮的联动是否要求「点击评论必滚入视口并强制绘制」——建议要，作 alwaysInclude 单条。  
2. 是否对 Markdown 模式共用同一 orchestrator——建议是。  
3. 基准是否进入 CI 门禁——建议先本机/夜间任务，避免 CI 机波动误杀。

---

## 十四、文档同步

- 总方案 M-Ed-3「详细设计」列指向本文。  
- 验收用例补 PERF-03～05。  
- M3c-2 装饰描述可加一句「绘制策略见 M-Ed-3」。
