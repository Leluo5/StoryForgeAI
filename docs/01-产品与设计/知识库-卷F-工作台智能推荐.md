# 知识库 · 卷 F · 工作台智能推荐

> 版本：v1.2 · 状态：**N2 合并卷**（2026-12-21）；**2026-12-22 回写：分层软召回 A–E 已落到 ContextPort 检索服务与推荐候选池**（见第四部 §三 实现注记）
> 项目：StoryForgeAI  
> 类型：产品 / 交互 / 接口设计（卷 F 单卷权威）  
> 合并策略：**N2** — 本文件为卷 F 唯一正文；历史六文件改为 stub  
> 源分册：M-Rec-1 · 优化方案（史）· 优化方向 · 候选与面板 · 加入生成对接 · 验收用例  
> **不并入**：[卷 E · 第六部 布局避让](./知识库-卷E-展示与工作台入口.md#part-e4-layout)（壳层约束）  
> 关联：[体系总览](./知识库体系整合优化总览.md) · [卷册门户](./知识库-卷册门户.md) · [ContextPort](./ContextPort服务端自调机制.md) · [子图注入自动化构建流程](./子图图谱-卷S2-注入流水线.md#part-s2-pipeline)  
> 追溯：[知识库文档簇-追溯表与后续批次](../03-规划与路线/知识库文档簇-追溯表与后续批次-2026-12-21.md)

---

## 卷册导读

| 部 | 锚点 | 原文件 |
|----|------|--------|
| 第一部 M-Rec-1 | [#part-f0-mrec1](#part-f0-mrec1) | 工作台智能推荐M-Rec-1详细设计.md |
| 第二部 优化方案（史） | [#part-f1-baseline](#part-f1-baseline) | 工作台智能推荐优化方案.md |
| 第三部 优化方向 | [#part-f2-direction](#part-f2-direction) | 工作台智能推荐优化方向.md |
| 第四部 候选与面板 | [#part-f3-candidates](#part-f3-candidates) | 工作台推荐候选集与面板状态机.md |
| 第五部 加入生成 | [#part-f4-extras](#part-f4-extras) | 推荐加入生成与子图注入对接.md |
| 第六部 验收 | [#part-f5-acceptance](#part-f5-acceptance) | 工作台智能推荐验收用例.md |

### 冲突裁决

1. 代码 + 契约（recommend / candidates / score）  
2. **本卷第一部（M-Rec-1）**  
3. 第四部、第五部  
4. 第二部 / 第三部（史稿与方向）  

### 与卷 E / G / 子图

| 主题 | 归属 |
|------|------|
| 抽屉与推荐并排、编辑器 ≥480 | [卷 E 第六部](./知识库-卷E-展示与工作台入口.md#part-e4-layout) |
| extras → 写作上下文 | 第五部 + [ContextPort](./ContextPort服务端自调机制.md) |
| 子图种子与参考素材块 | 第五部 + [子图注入流程](./子图图谱-卷S2-注入流水线.md#part-s2-pipeline) |


---

## 第一部　M-Rec-1 详细设计（实现权威） {#part-f0-mrec1}

> 源分册：`工作台智能推荐M-Rec-1详细设计.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-F/`）

---


### 一、范围与目标

#### 1.1 范围内（M-Rec-1）

| # | 能力 | 用户价值 |
|---|------|----------|
| 1 | **图谱一跳信号** | 出场角色相关设定/关系对象自动进入候选并加分 |
| 2 | **行为反馈闭环（基础）** | cite / 加入生成 / 忽略 影响后续排序，减少刷屏 |
| 3 | **理由可展开** | 主理由 + 次要信号，提升信任与可解释 |
| 4 | **生成前确认双向同步** | 面板勾选与「将带入生成」列表一致，少一步操作 |
| 5 | **查看 → 方案 D** | 打开抽屉定位条目，返回不丢推荐列表 |

#### 1.2 非范围

- 语义 embedding、探索位、负反馈长期画像 → M-Rec-2/3  
- 改写注入策略 E 或 tag 硬过滤默认值  
- 跨作品推荐、全站热门  

#### 1.3 成功标准（摘要）

- 场景角色变化后，其一跳关联条目稳定出现在前 8，且理由能体现「关系/关联」。  
- cite 或加入生成后，同一条目在短窗口内明显降权或不重复霸榜。  
- 生成前确认条与面板 `add_to_generation` 勾选状态双向一致。  
- 「查看」打开抽屉后关闭，推荐面板列表与滚动位置保持（或可接受的等价恢复）。  
- 任一新依赖失败均 fail-open，不阻断编辑与生成。

---

### 二、图谱一跳信号

#### 2.1 定义

对 `RecommendContext.sceneCharacterIds`（及精确名匹配到的 character id）取 **L0 作者图谱上的一跳邻居**：

- 邻居节点对应的 knowledge / character 条目；  
- 可选：关系边摘要（kind=`relation`，P1 展示，M-Rec-1 以节点条目为主）。

一跳结果进入：

1. **硬召回**（`pools.hard` / `pools.scene`），不受软上限 80 挤出；  
2. **打分加分**：`character` 信号或新增 `graph` 分量。

#### 2.2 数据来源

| 来源 | 说明 |
|------|------|
| 优先 | 当前会话已有的子图/snapshot 缓存（与注入流水线共享 graphVersion） |
| 其次 | 轻量接口：`GET/POST` 按 characterIds 查一跳 entry ids（limit 每角色 ≤10，总计 ≤30） |
| 失败 | 跳过一跳，回退 v1.0 仅 scene 档案本身 |

不在推荐请求内做全图遍历。

#### 2.3 候选装配变更

扩展 `PoolSlices` / 调用方约定：

```ts
// 调用方在 assemble 前准备
pools.hard = [
  ...sceneCharacterEntries,
  ...oneHopEntries,           // 新增
  ...extraEntryIdsAsCandidates // 已有：本轮 extras
];
```

`assembleCandidates` 已支持 hard 不受 soft quota 限制，**无需改合并算法**，只需调用方把一跳条目标 hard。

一跳条目建议带元数据供理由使用：

```ts
// 扩展候选可选字段（仅内存）
type GraphMeta = {
  viaCharacterId?: string;
  viaCharacterName?: string;
  relationType?: string; // 归一后的 7 类之一
};
```

#### 2.4 打分变更

在 `ScoreBreakdown` 增加可选分量（保持向后兼容）：

```ts
export type ScoreBreakdown = {
  tag: number;
  text: number;
  character: number;
  usage: number;
  typeFit: number;
  freshness: number;
  recentPenalty: number;
  /** M-Rec-1：图谱一跳，0–1 */
  graph?: number;
};
```

| 情况 | graph 分 |
|------|----------|
| 候选为 scene 角色档案本身 | 1.0（与原 character=1 一致，不重复加倍时可只走 character） |
| 候选为一跳邻居 | 0.75–0.9（有 relationType 时取高） |
| 仅 linkedIds 弱关联（旧逻辑） | 维持原 character 0.8–0.85，graph 可不填 |

**权重**：默认将 graph 并入 character 通道，避免大改 `DEFAULT_WEIGHTS`：

```text
character_signal' = max(character_signal, graph_signal)
```

若需独立可配置：

```ts
// 可选扩展
DEFAULT_WEIGHTS.graph = 0.12
// 同时略降 character 至 0.15，使总和仍 ≈1
```

M-Rec-1 **推荐采用 max 合并**，改动最小。

#### 2.5 理由模板扩展

| 主信号 | 文案 |
|--------|------|
| graph | 与出场角色「{name}」相关（{relationType?}） |
| character | 出场角色「{name}」的档案/相关设定 |

`primaryReason`：若 graph ≥ character 且 graph ≥ 其它，优先用 graph 模板。

---

### 三、行为反馈闭环（基础）

#### 3.1 事件

| event | 触发 | payload（最小） |
|-------|------|-----------------|
| `recommend_impress` | 卡片进入视口或列表渲染（可节流） | workId, entryId, position, requestId |
| `recommend_cite` | 引用成功 | workId, entryId, chapterId? |
| `recommend_add_gen` | 加入生成功 | workId, entryId |
| `recommend_open` | 点击查看 | workId, entryId |
| `recommend_dismiss` | 显式不感兴趣（若 UI 有入口）或连续换一批跳过（可选） | workId, entryId |
| `recommend_refresh` | 换一批 | workId, excludeIds[] |

M-Rec-1 **必做**：`cite`、`add_gen`、`open`（弱）、服务端或 BFF 可先落库或写 Redis。  
`impress` / `dismiss` 可先前端本地，再上送。

#### 3.2 存储（建议）

轻量键值即可，不必上复杂特征库：

```text
rec:stat:{authorId}:{entryId} → { cite: n, addGen: n, open: n, dismiss: n, lastCiteAt }
rec:recent:{authorId}:{workId} → 最近 cite/add 的 entryId 列表（TTL 7d）
```

或复用现有 analytics 管道，推荐服务读聚合结果。

#### 3.3 排序影响

在 `scoreCandidate` 之后或 `recentPenalty` 中扩展：

| 条件 | 效果 |
|------|------|
| entryId ∈ 本 work 近 24h 已 cite/add_gen | multiplier ×0.25～0.4（强降权） |
| entryId ∈ recentRefIds（已有） | 维持 ×0.3 |
| 历史 cite 高且非最近刷屏 | 微升 +0.03～0.05（可选，M-Rec-1 可只做降权） |
| dismiss 后 7 日内 | 直接不进列表或 ×0.05 |

**原则**：先做「防重复霸屏」降 gr，升权可放到 M-Rec-2。

#### 3.4 请求上下文扩展

```ts
// RecommendContext 增量
recentRefIds?: string[];           // 已有
recentPositiveIds?: string[];      // 近 24h cite/add_gen（服务端可自填）
blockedIds?: string[];             // dismiss 屏蔽
```

客户端仍传 `recent_ref_ids`；服务端合并行为库后的 blocked / recentPositive。

#### 3.5 API

```text
POST /api/works/:workId/recommend/events
```

```json
{
  "events": [
    { "type": "cite", "entry_id": "...", "chapter_id": "...", "ts": 1732 }
  ]
}
```

Fail-open：事件丢失不影响推荐主路径；批量上报、可丢。

---

### 四、理由可展开

#### 4.1 响应字段

```ts
type RecommendReason = {
  primary: string;           // 一句话，列表默认展示
  signals?: Array<{
    key: 'tag' | 'text' | 'character' | 'graph' | 'usage' | 'type' | 'freshness' | 'cold';
    label: string;           // 短文案
    weight?: number;         // 可选，调试用
  }>;
};
```

列表项：

```json
{
  "reason": "与出场角色「沈青」相关",
  "reason_detail": {
    "primary": "与出场角色「沈青」相关",
    "signals": [
      { "key": "graph", "label": "一跳关联 · 盟友" },
      { "key": "tag", "label": "标签「权谋」重叠" }
    ]
  }
}
```

兼容：旧客户端只读 `reason` 字符串即可。

#### 4.2 UI

```
┌────────────────────────────────────────┐
│ [图标] 标题                      ···   │
│ 类型 · 与出场角色「沈青」相关      ▾   │
│ （展开）                               │
│  · 一跳关联 · 盟友                     │
│  · 标签「权谋」重叠                    │
│ [引用] [加入生成] [查看]               │
└────────────────────────────────────────┘
```

- 默认收起，只显示 primary。  
- 点击 ▾ 或理由行展开，不跳页。  
- 不展示原始百分数（除非设置开启，基线已有开关）。

#### 4.3 生成逻辑

`primaryReason` 仍取最高信号模板；`signals` 取 breakdown 中 ≥ 阈值（如 0.3）的项，最多 3 条，按分降序。

---

### 五、生成前确认双向同步

#### 5.1 状态单一来源

以会话内 `GenerationExtras` 为唯一源（见对接文档）：

```ts
extraFocusIds / extraEntryIds / labels
```

推荐面板与生成前确认条均为该状态的视图。

#### 5.2 同步规则

| 操作 | 结果 |
|------|------|
| 面板点击「加入生成」 | extras 追加 id + label；确认条出现对应 chip |
| 面板取消（若已加入则按钮变「已加入/取消」） | extras 移除 |
| 确认条取消 chip | extras 移除；面板对应项恢复「加入生成」 |
| 确认条清空 | extras 清空；面板全部恢复 |
| 开始生成 | 读取 extras 写入 BuildSubgraphInjectInput；成功后按对接文档清空或保留 |

#### 5.3 UI 状态

| 条目与 extras 关系 | 主按钮文案 |
|--------------------|------------|
| 未加入 | 加入生成 |
| 已加入 | 已加入（或「取消加入」） |

编辑器 surface 仍以「引用」为主按钮时，「加入生成」为次按钮；roleplay 可对调（基线已有）。

#### 5.4 与推荐刷新

刷新推荐列表 **不清除** extras。已加入的 id 可在列表中高亮或置顶硬召回（基线 hard 已支持 extraIds）。

---

### 六、「查看」跳转方案 D

#### 6.1 行为

1. 点击「查看」→ 打开知识库抽屉（方案 D），`scope` 优先 work，定位 `entryId`。  
2. 推荐面板：**不卸载**，仅失焦或保持右侧打开（遵循布局避让：窄屏可 overlay）。  
3. 关闭抽屉后，推荐列表数据与滚动位置保持；若期间章节切换则按基线重新请求。

#### 6.2 路由 / 状态参数

```ts
openKnowledgeDrawer({
  scope: 'work' | 'author',
  workId,
  entryId,
  from: 'recommend',
});
```

`from=recommend` 供抽屉返回时埋点或「返回推荐」弱提示（可选）。

#### 6.3 布局

沿用 [工作台推荐与知识库抽屉布局避让](./知识库-卷E-展示与工作台入口.md#part-e4-layout)：编辑器 ≥480、互斥让路、overlay。M-Rec-1 不新增布局规则。

---

### 七、接口与类型增量汇总

#### 7.1 POST `/api/works/:workId/recommend`（响应增量）

```json
{
  "items": [
    {
      "id": "...",
      "reason": "与出场角色「沈青」相关",
      "reason_detail": {
        "primary": "与出场角色「沈青」相关",
        "signals": [
          { "key": "graph", "label": "一跳关联 · 盟友" }
        ]
      },
      "score": 0.81,
      "actions": ["cite", "add_to_generation", "open"],
      "in_generation": false
    }
  ]
}
```

`in_generation`：可选，服务端不知会话态时可省略，由前端用 extras 计算。

#### 7.2 POST `/api/works/:workId/recommend/events`（新增）

见 §3.5。

#### 7.3 一跳查询（可选独立或内嵌）

内嵌：推荐服务在组装候选时自行查一跳。  
或：

```text
POST /api/works/:workId/graph/one-hop
{ "character_ids": ["..."], "limit_per_node": 10 }
→ { "entries": [ { "id", "title", "type", "via_character_id", "relation_type" } ] }
```

#### 7.4 TS 类型（实现侧）

- `ScoreBreakdown.graph?`  
- `RecommendReason` / `reason_detail`  
- `RecommendContext.blockedIds?` / `recentPositiveIds?`  
- 候选 `GraphMeta`（内部）

契约文档 §5.6 需追加 `reason_detail` 与 events 端点说明。

---

### 八、实现顺序建议

1. **一跳硬召回 + graph 信号 max 合并**（调用方装配 + score 小改 + 理由模板）  
2. **reason_detail 响应与面板展开 UI**  
3. **GenerationExtras 与确认条 / 面板双向绑定**（多为前端）  
4. **查看 → 抽屉定位 + 面板保活**  
5. **行为事件上报 + recent 降权读路径**（可先只做 cite/add_gen → recentRefIds 增强）

每步均可独立合并，保持 fail-open。

---

### 九、验收用例（M-Rec-1 增量）

| ID | Given | When | Then |
|----|-------|------|------|
| MR1-G01 | 章节出场角色 A，A 在图谱有一跳设定 S | 打开推荐 | S 出现在列表；理由含 A 或关系类型 |
| MR1-G02 | 一跳查询失败 | 打开推荐 | 仍返回角色档案与其它规则结果，无红屏 |
| MR1-B01 | 用户 cite 条目 X | 防抖后刷新推荐 | X 降权或不在前 5 |
| MR1-B02 | 用户加入生成 Y | 打开确认条 | 见 Y；面板 Y 为已加入态 |
| MR1-B03 | 确认条移除 Y | — | 面板 Y 恢复「加入生成」 |
| MR1-R01 | 列表项有多信号 | 展开理由 | 见 primary + ≤3 条 secondary |
| MR1-O01 | 点击查看 Z | 打开抽屉 | 定位 Z；关闭后推荐列表仍在 |
| MR1-F01 | events 接口 5xx | cite 成功 | 引用本身成功；仅统计丢失 |

可并入 [工作台智能推荐验收用例](./知识库-卷F-工作台智能推荐.md#part-f5-acceptance) 附录。

---

### 十、风险与降级

| 风险 | 降级 |
|------|------|
| 图谱一跳延迟 | 超时跳过；先出无 graph 结果再可选二次刷新 |
| 行为库不可用 | 仅用客户端 recentRefIds |
| 理由过长 | signals 最多 3；文案模板截断 |
| 双开抽屉+推荐挤占宽度 | 严格走既有避让，不新增例外 |

---

### 十一、修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| v1.0 | 2026-11-28 | 首版：M-Rec-1 五能力详细设计、接口增量、实现顺序与验收 |

---

*M-Rec-1 做完后，推荐从「静态规则列表」变为「懂当前角色关系、能记住你刚用过什么、理由可点开看」的轻量助手，且仍不与注入抢权。*


---

## 第二部　智能推荐优化方案（基线史稿） {#part-f1-baseline}

> 源分册：`工作台智能推荐优化方案.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-F/`）

### 一、问题与目标

#### 1.1 现状痛点

| 痛点 | 表现 |
|------|------|
| 找素材靠搜 | 作者需先想起关键词，冷启动与「不知道库里有什么」时无效 |
| 推荐与场景脱节 | 若只按全局热度，续写打斗章仍推言情设定 |
| 与注入抢戏 | 推荐若塞满侧栏，干扰写作；与 Agent 上下文重复感知 |
| 不可解释 | 「为什么推这条」不清晰，信任度低 |

#### 1.2 目标

1. 在 **不离开编辑器** 的前提下，主动给出 3–8 条高相关素材/角色/技法。  
2. 一键 **引用到当前作品/章节** 或 **加入本次生成上下文**。  
3. 延迟感知 &lt; 300ms（缓存命中）或 &lt; 1.5s（轻量重算）；失败不可阻断写作。  
4. 每条推荐可展示简短 **理由**（可折叠）。

#### 1.3 非目标（本期）

- 不替代知识库全页管理与复杂筛选。  
- 不做跨作者/全站热门（仅本作者库 + 当前作品）。  
- 不自动改正文（推荐不是自动插入段落，除非用户点「引用」）。

---

### 二、推荐槽位与入口

#### 2.1 槽位布局（工作台）

```
┌─ 工作台 Header ─────────────────────────────────────────────┐
│  …  [知识库]  [推荐 · n]  …                                   │
├──────────┬──────────────────────────────┬───────────────────┤
│ 左：目录/ │ 中：编辑器 / 剧情 / 版图      │ 右：上下文         │
│ 知识库抽屉│                              │ ┌ 智能推荐 ──────┐ │
│ (方案 D)  │                              │ │ 场景相关 · 可引用│ │
│          │                              │ │ 卡片 × 3–8     │ │
│          │                              │ │ [换一批] [设置] │ │
│          │                              │ └────────────────┘ │
│          │                              │ （可与角色/工具叠层）│
└──────────┴──────────────────────────────┴───────────────────┘
```

| 入口 | 形式 | 优先级 |
|------|------|--------|
| **A. 右侧推荐面板** | 默认折叠为条，展开为列表；写作态主入口 | P0 |
| **B. Header「推荐」** | 打开/聚焦面板；角标显示新条数 | P0 |
| **C. 知识库抽屉顶区** | 「为你推荐」横滑 3 条，进抽屉仍可手搜 | P1 |
| **D. 空行/选区快捷** | 选中段落后浮层「相关素材」 | P2 |
| **E. 生成前确认条** | Agent 开写前「将带入：…」可勾选推荐项 | P1 |

与方案 D 关系：抽屉负责 **搜与管**；推荐面板负责 **推与引**。二者数据源可共享，UI 不合并成一块以免职责不清。

左右同开时的避让与窄屏策略：[工作台推荐与知识库抽屉布局避让](./知识库-卷E-展示与工作台入口.md#part-e4-layout)。  
验收：[工作台智能推荐验收用例](./知识库-卷F-工作台智能推荐.md#part-f5-acceptance)。

---

### 三、推荐对象类型

| kind | 内容 | 主操作 |
|------|------|--------|
| `knowledge` | 知识库条目（任意 type） | 引用到作品 / 查看 / 加入生成上下文 |
| `character` | 角色档案（含未建档名可降级为「仅名字」） | 插入提及 / 打开档案 / 加入子图焦点 |
| `relation` | 一条关系边摘要（A—关系→B） | 加入生成上下文（硬约束提示） |
| `technique` | 技法类条目（可与 knowledge 合并展示） | 引用 |
| `plot_beat` | 情节模板节拍（可选） | 插入到情节树（P2） |

MVP：**knowledge + character**；relation 随子图策略复用，P1。

---

### 四、信号与打分

#### 4.1 上下文信号（Context Snapshot）

每次调度推荐时采集（均可缺省）：

```ts
interface RecommendContext {
  workId: string;
  chapterId?: string;
  /** 编辑器光标前后各 N 字，默认 200+200 */
  textWindow?: string;
  /** 出场/选中角色 id 或名字 */
  sceneCharacterIds?: string[];
  sceneCharacterNames?: string[];
  /** 章节或作品已有标签 slug */
  workTags?: string[];
  chapterTags?: string[];
  /** 最近引用过的 entry id，降权防重复 */
  recentRefIds?: string[];
  /** 当前工具：editor | plot | role_map | roleplay */
  surface: 'editor' | 'plot' | 'role_map' | 'roleplay';
  taskType?: 'scene_write' | 'roleplay' | 'plot_derive' | 'duet';
}
```

#### 4.2 分项分数（0–1 归一前可先用原始分）

| 信号 | 权重默认 | 计算要点 |
|------|----------|----------|
| **Tag 重叠** | 0.30 | `\|entry.tags ∩ (workTags∪chapterTags∪从窗口抽的关键词映射)\|` / 归一 |
| **文本相似** | 0.25 | 标题+preview 与 textWindow 的关键词/embedding 命中（MVP：分词重叠） |
| **角色关联** | 0.20 | entry 为 scene 角色档案，或 novel 含这些角色，或 links 命中 |
| **用途标签** | 0.10 | 含 `可引用` / `核心设定` 加权；`已归档` 降权 |
| **类型契合** | 0.10 | surface=editor 提高 technique/setting；role_map 提高 character；plot 提高 plot_template |
| **新鲜与质量** | 0.05 | 近更新微加分；无 preview/空 tags 微减 |
| **去重惩罚** | — | recentRefIds 命中则 ×0.3 或不进列表 |

最终：

```text
score = Σ (weight_i * signal_i)
若 mode 需要：再乘 typePrior(surface, type)
```

#### 4.3 与子图注入的关系

| | 智能推荐 | 子图注入 |
|--|----------|----------|
| 时机 | 写作过程中持续/节流刷新 | 点击生成时 |
| 输出 | 可点击卡片 | Prompt 槽位文本 |
| 用户控制 | 强（采纳才进正文/上下文） | 策略 E 默认自动带硬关系 |

推荐面板可提供「加入本次生成」→ 写入本轮 `extraFocusIds` / `extraEntryIds`，供注入流水线读取（扩展 `BuildSubgraphInjectInput` 可选字段）。

字段级对接与生成前确认条见：[推荐加入生成与子图注入对接](./知识库-卷F-工作台智能推荐.md#part-f4-extras)。

规则打分实现：`02-技术与架构/workbench-recommend-score.ts`（`scoreCandidate` / `rankRecommendations` / `coldStartRank`）。

候选集裁库、面板状态机：  
- [工作台推荐候选集与面板状态机](./知识库-卷F-工作台智能推荐.md#part-f3-candidates)  
- `02-技术与架构/workbench-recommend-candidates.ts`（`assembleCandidates`）

Tag 侧与《图谱子图的标签过滤设计》一致：推荐用重叠加分；注入默认 `boost_only`。

---

### 五、触发与刷新策略

| 触发 | 行为 |
|------|------|
| 打开工作台 / 切换章节 | 立即请求一版 |
| 文本窗口变化 | **防抖 800ms** 后重算 |
| 出场角色变化 | 防抖 300ms |
| 手动「换一批」 | 排除当前已展示 id，取后续候选 |
| 引用成功 | 该项移出或降权，补一条新推荐 |
| 生成结束 | 可选刷新一版 |

**缓存**：`hash(workId, chapterId, sceneIds, tagSet, surface)` → 结果 60s；文本窗口仅用「特征词集合」进 hash，避免每字失效。

**限流**：同作者 1 req/s；失败用上一版缓存。

---

### 六、排序、截断与多样性

1. 按 score 降序。  
2. **多样性**：同 type 最多 3 条；前 5 条内至少 2 种 type（候选不足则放宽）。  
3. 截断 **8 条**（面板默认展示 5，展开看 8）。  
4. score &lt; 0.15 不展示（避免强行凑数）；全员过低则走冷启动。

#### 6.1 冷启动

当库空或分都低：

- 展示「本作品最近更新的 3 条」+ 「带可引用标签的 2 条」+ 引导录入。  
- 文案区分：「暂无高相关，为你展示最近素材」。

---

### 七、卡片 UI

```
┌────────────────────────────────────────┐
│ [类型图标] 标题                    92% │
│ 类型 · 理由：与本章标签「权谋」重叠    │
│ [引用] [加入生成] [查看]               │
└────────────────────────────────────────┘
```

| 元素 | 规格 |
|------|------|
| 相关度 | 可选显示整数分或隐藏（设置项）；默认显示简短理由不显示百分数以免伪精确 |
| 理由 | 一句话，来自主信号模板（见 §8） |
| 主按钮 | 编辑器 surface：`引用`；roleplay：`加入生成` |
| 次按钮 | 查看（抽屉或方案 C） |

视觉：与知识库 cyan 语义一致；卡片 `--bg-card`，间距 8px。

#### 7.1 面板状态

| 状态 | UI |
|------|-----|
| loading | 3 条骨架 |
| empty | 冷启动或「写一点内容后将出现推荐」 |
| error | 静默用缓存；角标不报红；设置里可「重试」 |
| ready | 列表 + 换一批 |

---

### 八、理由模板（可解释）

| 主信号 | 理由文案示例 |
|--------|----------------|
| tag | 与本章标签「{tag}」相关 |
| text | 与当前段落关键词「{kw}」相关 |
| character | 出场角色「{name}」的档案/相关设定 |
| usage | 标记为可引用素材 |
| type | 适合当前{写作/情节/版图}场景 |
| cold | 最近更新的素材 |

只展示 **得分最高的一个** 理由，避免啰嗦。

---

### 九、接口草案

```text
POST /api/works/:workId/recommend
```

请求：

```json
{
  "chapter_id": "...",
  "surface": "editor",
  "text_window": "...",
  "scene_character_ids": [],
  "scene_character_names": [],
  "work_tags": [],
  "chapter_tags": [],
  "recent_ref_ids": [],
  "exclude_ids": [],
  "limit": 8
}
```

响应：

```json
{
  "code": 0,
  "data": {
    "items": [
      {
        "id": "entry-uuid",
        "kind": "knowledge",
        "type": "setting",
        "title": "...",
        "preview": "...",
        "tags": ["权谋"],
        "score": 0.72,
        "reason": "与本章标签「权谋」相关",
        "actions": ["cite", "add_to_generation", "open"]
      }
    ],
    "stale": false,
    "cold_start": false
  }
}
```

Fail-open：`code=0` 且 `items=[]` 或返回 stale 缓存，**不**用 5xx 打断前端。

---

### 十、设置与隐私

| 项 | 默认 |
|----|------|
| 启用智能推荐 | 开 |
| 显示相关度数字 | 关 |
| 自动刷新 | 开（防抖） |
| 推荐范围 | 本作品优先，不足补全局库 |

仅使用作者本人知识库与当前作品数据。

---

### 十一、验收要点

- [ ] 切换章节后推荐主题随 work/chapter tags 变化  
- [ ] 连续输入时请求被防抖，不每键触发  
- [ ] 引用后该项降权，「换一批」不重复近 3 次已展示（exclude）  
- [ ] 知识库为空时冷启动文案正确且可点录入  
- [ ] 推荐服务失败时编辑器仍可用，面板不红屏  
- [ ] 「加入生成」后的一次生成能在注入 meta 中看到 extra ids（联调）  

---

### 十二、落地优先级

| 级 | 内容 |
|----|------|
| **P0** | 右栏面板 + tag/角色/用途规则打分 + 引用 + 防抖刷新 |
| **P1** | 加入生成、抽屉顶区横滑、理由模板、多样性、缓存 |
| **P2** | 选区浮层、embedding 相似、plot_beat、相关度数字开关 |

---

### 十三、实现顺序建议

1. `RecommendContext` 采集（编辑器选区/章节 API）  
2. 规则打分 MVP（无 LLM）  
3. 面板 UI + cite  
4. 与注入 `extraEntryIds` 打通  
5. 文本相似增强（分词 → embedding）  

---

*推荐与方案 D、子图注入、标签体系共用条目与 tags，勿另起一套标签命名空间。*


---

## 第三部　智能推荐优化方向 {#part-f2-direction}

> 源分册：`工作台智能推荐优化方向.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-F/`）

### 一、背景与定位

#### 1.1 已完成基线（v1.0）

| 能力 | 文档 / 实现 |
|------|-------------|
| 右栏推荐面板 + Header 入口 | 优化方案 §2 |
| Tag / 文本 / 角色 / 用途 / 类型规则打分 | `workbench-recommend-score.ts` |
| 候选裁库（Work / Global / Scene pool） | `workbench-recommend-candidates.ts` |
| 防抖刷新、缓存、冷启动、多样性截断 | 优化方案 §5–§6 |
| 「加入生成」→ `extraEntryIds` / `extraFocusIds` | 对接文档 + 契约 5.6 |
| 与方案 D 布局避让 | 布局避让文档 |
| 验收用例 | 验收用例文档 |

#### 1.2 本稿目标

1. 明确从「规则多信号 + 静态排序」向「规则 + 语义 + 行为反馈」混合排序演进的路径。  
2. 给出可执行的优先级切片（M-Rec-1 / 2 / 3），便于排期与验收。  
3. 保持 **fail-open、低打扰、本作者数据边界** 不变。

#### 1.3 非目标

- 不替代知识库全页管理与复杂筛选。  
- 不做跨作者 / 全站热门推荐。  
- 不自动改正文（推荐仍需用户显式引用或加入生成）。  
- 本期不引入重型在线学习排序模型（预留接口即可）。

---

### 二、优化方向总览

```text
信号质量 ↑          行为闭环 ↑          场景理解 ↑          工程体验 ↑
├─ 语义相似         ├─ cite/忽略统计    ├─ 图谱一跳          ├─ 预计算索引
├─ 图谱邻近         ├─ 会话级适应       ├─ 情节位置先验      ├─ 延迟与降级
├─ 质量与新鲜       ├─ 负反馈屏蔽       ├─ 多章连贯          ├─ 可观测与 A/B
└─ 探索位           └─ 轻量作者画像     └─ 选区浮层          └─ 理由可解释
```

四条主线与知识库总览「推」主线对齐：**主动、可解释、可一键用、不打断写作**。

---

### 三、信号与排序层

#### 3.1 语义相似升级

| 项 | 说明 |
|----|------|
| 现状 | 分词重叠（MVP） |
| 目标 | 文本窗口 + 条目标题/preview 计算轻量 embedding 相似度，与 tag/角色信号加权融合 |
| 约束 | 可本地小模型或低成本 API；失败时回退分词，不影响主路径 |
| 融合建议 | `score = 0.55 * rule_score + 0.45 * semantic_score`（权重可配置） |
| 优先级 | **P1.5** |

#### 3.2 图谱邻近信号

| 项 | 说明 |
|----|------|
| 现状 | 角色关联较弱，主要依赖 sceneCharacterIds |
| 目标 | 将「当前出场角色一跳关系边」对应条目作为 **硬召回 + 加分**；复用子图构建中间结果，避免重复计算 |
| 与注入关系 | 推荐侧用邻近做召回/加分；注入侧仍走策略 E + tag boost_only，职责不混 |
| 优先级 | **P1** |

#### 3.3 行为反馈闭环

| 信号 | 采集 | 使用 |
|------|------|------|
| cite / 加入生成 | 成功后记一次正反馈 | 该 entry / 同 tag 长期微升权 |
| 查看（打开详情） | 记弱正反馈 | 微升权 |
| 换一批 / 滚动跳过 | 记曝光未转化 | 短期降权 |
| 显式「不感兴趣」 | 用户点击 | 短期屏蔽（如 7 天或 N 次推荐内） |

实现要点：

- 统计粒度：author + entry（或 tag），用简单 CTR 或贝叶斯平滑，避免稀疏爆炸。  
- 仅影响推荐排序，**不**写回知识库质量分。  
- 优先级：**P1.5**。

#### 3.4 情节位置与类型先验

| 项 | 说明 |
|----|------|
| 输入 | 当前章节在大纲/情节树中的粗位置（开篇 / 发展 / 冲突 / 高潮 / 收尾），可缺省 |
| 行为 | 调整 typePrior：高潮提高 technique、关系边；开篇提高 setting / character |
| 优先级 | **P2** |

#### 3.5 多样性与探索

在现有「同 type 最多 3、前 5 至少 2 种 type」之上：

- 增加 **探索位**（默认第 6 或第 8 位）：低相关但高 quality / 久未曝光条目。  
- 支持负反馈后的临时屏蔽。  
- 优先级：**P2**。

---

### 四、候选与召回层

#### 4.1 预计算与索引

| 目标 | 手段 |
|------|------|
| 降低全库扫描 | Work pool + 高频 tag 组合增量物化或 Redis 缓存 |
| 支撑多信号 | 召回阶段只出小集合（≤80），打分阶段再融合语义/行为 |
| 失效策略 | 条目更新 / 引用变更 / 标签变更时失效对应池 |

#### 4.2 硬召回扩展

在现有「场景角色 + 精确名匹配 + 本轮 extraIds」之外：

1. 本章已引用条目的 **一跳关联**（上限控制）。  
2. 最近 K 次生成用过的关键设定（可配置，默认关闭或仅本会话）。

#### 4.3 多作品信号（可选、默认关）

同一作者其他作品中，同 tag 且历史 cite 高的条目，可作为冷启动补充。须显式设置开启，并明确数据边界文案。

---

### 五、交互与可解释性

| 方向 | 说明 | 优先级 |
|------|------|--------|
| 理由可展开 | 主信号一句话 + 可展开次要信号；点击理由可反向收窄列表 | P1.5 |
| 生成前确认双向同步 | 面板勾选 ↔「将带入生成」列表同步，减少二次操作 | P1 |
| 选区浮层 | 选中段落后浮层展示 2–3 条强相关，支持引用/加入生成 | P2 |
| 查看跳转抽屉 | 「查看」打开方案 D 并定位条目，返回时保留推荐列表上下文 | P1 |

视觉与布局继续遵循方案 D 避让规则（编辑器宽 ≥480、互斥让路、overlay）。

---

### 六、个性化与学习（中长期）

| 能力 | 说明 | 阶段 |
|------|------|------|
| 作者偏好画像 | 统计各 type / tag category 的 cite 率与忽略率，生成 per-author 权重微调 | M-Rec-3 |
| 会话级适应 | 连续忽略某类则临时降权；「换一批」后提高探索比例 | M-Rec-2 |
| 质量/排序模型预留 | 规则分 + embedding 分作为特征；后续可接轻量 ranker 或离线 LLM 质量分蒸馏 | 预留接口 |

原则：先规则 + 统计，再考虑模型；任何学习结果仅影响推荐，不污染条目主数据。

---

### 七、工程与体验保障

| 维度 | 要求 |
|------|------|
| 延迟 | 缓存命中目标 &lt;150ms；重算目标 &lt;800ms；文本特征用特征词集合 hash，避免每字失效 |
| 降级 | 继续 fail-open；语义/行为服务失败时回退纯规则分；全员过低走冷启动文案 |
| 可观测 | 记录主信号分布、cite 转化率、冷启动占比、探索位曝光与转化 |
| 配置与 A/B | 权重、召回配额、是否开启 embedding/行为信号做成可配置，支持小流量验证 |
| 隐私 | 仅本作者知识库与当前作品数据；行为日志不用于跨作者 |

---

### 八、落地切片（建议 backlog）

#### 8.1 M-Rec-1（高 ROI，建议优先）

- 图谱一跳信号接入硬召回 + 打分。  
- 行为反馈基础采集（cite / 加入生成 / 忽略）与短期降权/升权。  
- 理由可展开（主 + 次要信号）。  
- 生成前确认条与面板勾选双向同步。  
- 「查看」跳转方案 D 并保留上下文。

**验收关注**：场景角色变化后推荐明显偏向关联设定；cite 后同类不再刷屏；失败不阻断写作。

#### 8.2 M-Rec-2

- 文本语义相似（embedding 或强化分词 + 同义词）并与规则分融合。  
- Work pool / 高频 tag 预计算索引。  
- 探索位 + 显式负反馈屏蔽。  
- 会话级简单适应。

**验收关注**：纯关键词对不上但语义相关的条目能进入前列；探索位有曝光且可关闭。

#### 8.3 M-Rec-3

- 情节位置类型先验。  
- 选区浮层（P2 入口落地）。  
- 作者偏好轻量画像。  
- 可观测看板与权重 A/B 脚手架。

---

### 九、决策表（与基线对齐）

| 议题 | 决策 |
|------|------|
| 与 v1.0 关系 | 增量演进，不推翻规则打分与候选框架 |
| 语义失败 | 回退分词/规则，不空窗、不报错打断 |
| 行为数据用途 | 仅推荐排序，不写回 entry 质量分、不跨作者 |
| 图谱信号 | 推荐用邻近召回/加分；注入仍走既有策略 E |
| 探索与多样性 | 保留 type 多样性规则，额外增加可选探索位 |
| 多作品信号 | 默认关闭，需显式开启 |
| 模型化 | 先统计与可配置权重，ranker/LLM 质量分仅预留 |

---

### 十、文档与实现索引

| 内容 | 位置 |
|------|------|
| 基线方案 | [工作台智能推荐优化方案](./知识库-卷F-工作台智能推荐.md#part-f1-baseline) |
| 候选与状态机 | [工作台推荐候选集与面板状态机](./知识库-卷F-工作台智能推荐.md#part-f3-candidates) |
| 注入对接 | [推荐加入生成与子图注入对接](./知识库-卷F-工作台智能推荐.md#part-f4-extras) |
| 打分实现 | `02-技术与架构/workbench-recommend-score.ts` |
| 候选实现 | `02-技术与架构/workbench-recommend-candidates.ts` |
| 接口契约 | `02-技术与架构/接口契约.md` §5.6 |

后续若 M-Rec-1 定稿细节（字段、事件名、权重默认值），应回写基线方案对应章节或另附「行为事件与权重配置」附录，并更新本索引。

---

### 十一、修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| v1.0 | 2026-11-28 | 首版：在 v1.0 基线之上整理信号、召回、交互、个性化与三期切片 |
| v1.1 | 2026-12-22 | 第四部 §三 回写实现注记：分层软召回 A–E 落到 `knowledge-recall.service.ts`，参数 / 命中原因 / 分数 / 去重 / 配额口径与开关 `KNOWLEDGE_RECALL_LAYERED`（service-only，默认关） |
| v1.2 | 2026-12-22 | 收尾回写：**推荐端点 `loadPoolCandidates` 已切 A–E**（同一召回服务 + 同一 SQL 带 tags/search_text，角色条目保留，80 池 56/24），无标签 / 异常回落原 `updated_at`；响应字段与打分链路不变 |

---

*推荐优化坚持「主动但不打扰、可解释可关闭、与注入职责分离」。新信号与行为闭环必须保持 fail-open，并与标签体系、子图过滤共用同一套 tag 与条目模型。*


---

## 第四部　候选集与面板状态机 {#part-f3-candidates}

> 源分册：`工作台推荐候选集与面板状态机.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-F/`）
> **状态：已实现（2026-12-21，面板与五级优先级部分）**：右栏五级优先级
> ①生成中/错误提示 ②生成前确认条 ③用户显式打开的角色详情 ④智能推荐列表 ⑤空态占位
> 由 `apps/web/src/workbench/layout/right-rail-priority.ts` 表达并接入 `workbench-page.tsx`；
> ② 由 `generation-extras-bar.tsx` 承载（固定在列表上方 36–40px，不随滚动消失）；单测 `layout/right-rail-priority.test.ts`。

### 一、候选集裁库目标

在打分之前把「可能相关的条目」控制在可接受规模，避免全库扫描。

| 目标 | 指标 |
|------|------|
| 召回够用 | 场景相关条目尽量进入候选 |
| 量可控 | 单次候选 **上限 80**（默认），再交给 `rankRecommendations` 截到 8 |
| 本作品优先 | 当前作品引用/归属条目优先入池 |
| 可降级 | 本作品不足时补全局库，而不是空列表 |

---

### 二、数据范围定义

| 池 | 定义 |
|----|------|
| **Work pool** | ① 显式引用到本作品的知识条目；② `workId` 作用域下的角色档案；③ 本章/本作品挂载的设定（若有 work 级关联表） |
| **Global pool** | 作者名下全局知识库，排除已在 work pool 的 id |
| **Scene pool** | `sceneCharacterIds` 对应 character 条目 + 其 `links` 一跳条目（最多 20） |

合并顺序（并集，保留来源标记）：

```text
candidates = Scene pool
  ∪ top Work pool (by updated_at / referenced)
  ∪ fill from Global pool until maxCandidates
```

---

### 三、召回策略（分层）

#### 3.1 硬召回（必进候选，不受 80 上限挤出）

1. `sceneCharacterIds` 对应档案  
2. 标题/name 精确匹配 `sceneCharacterNames` 的 character  
3. 用户本轮 `GenerationExtras.extraEntryIds`（若刷新推荐时仍想看到已选）

硬召回单独计数，**额外**占用额度，但最终 rank 仍统一打分。

#### 3.2 软召回（填满额度）

按顺序取，直到 `maxCandidates`：

| 步 | 条件 | 建议条数上限 |
|----|------|----------------|
| A | Work pool 中 tags 与 `workTags∪chapterTags∪windowTagHints` 有交 | 40 |
| B | Work pool 近 30 天更新 | 20 |
| C | Work pool 带「可引用」「核心设定」 | 15 |
| D | Global：tags 有交 | 20 |
| E | Global：近 14 天更新 | 10 |

去重按 `id`。类型过滤可选：`surface=role_map` 时提高 character 比例（召回阶段不删其他 type，只调整取数配额）。

#### 3.3 查询示意（伪 SQL）

```text
-- Work referenced
SELECT e.* FROM knowledge_entry e
JOIN work_knowledge_ref r ON r.entry_id = e.id
WHERE r.work_id = :workId AND e.author_id = :authorId

-- Tag overlap (GIN)
WHERE e.tags && :tagArray   -- PostgreSQL array overlap

ORDER BY e.updated_at DESC
LIMIT :n
```

无关联表时降级：全局库按 tag + updated_at 召回，在应用层用「是否被本作品引用」boost（已在打分 usage/referenced 体现）。

#### 3.4 参数

```ts
interface CandidateFetchOptions {
  maxCandidates?: number;      // default 80
  workTagLimit?: number;       // 40
  includeGlobal?: boolean;     // default true
  preferWorkRatio?: number;    // 0.7 → 至少 70% 名额尝试来自 work+scene
}
```

> **实现注记（2026-12-22，P1 分层软召回 A–E）**
>
> - **落点**：五档取数在 `apps/api/src/knowledge/knowledge-recall.service.ts`（`KnowledgeRecallService`），
>   由 ContextPort 参考素材组装（`knowledge-context.service.ts#collectReferenceBlocks`）调用：
>   `reference_blocks.source='retrieve'` 的条目改为按 A–E 命中并带分数排序；`extra` / `pin` 仍是更高优先级的硬来源。
> - **取数**：一条 SQL 用 `UNION ALL` 表达 A–E，每档独立 `ORDER BY updated_at DESC, id` + `LIMIT`；
>   标签命中与「可引用」判定各用一次 CTE 聚合，**不按行回查**（单次调用 1 条 SQL）。
> - **参数**：默认值即上文 `CandidateFetchOptions`（80 / 40 / true / 0.7），越界夹紧；
>   可由 `KNOWLEDGE_RECALL_MAX_CANDIDATES`、`KNOWLEDGE_RECALL_WORK_TAG_LIMIT`、
>   `KNOWLEDGE_RECALL_PREFER_WORK_RATIO`、`KNOWLEDGE_RECALL_INCLUDE_GLOBAL` 覆盖（无新增表）。
> - **命中原因与分数**：A `work_tag_overlap` / B `work_recent_update` / C `work_citable` /
>   D `global_tag_overlap` / E `global_recent_update`；分数 = 层基础分
>   （A 0.80 > C 0.65 > B 0.50 > D 0.40 > E 0.25）+ 标签命中（每个 +0.05，最多 3 个）+ 近 7 天 +0.05，夹在 0–1。
>   同一 `id` 多层命中只保留一次（主档位取最小字母，`tiers` 记录全部命中层）。
> - **配额**：`workTagLimit` 只约束 A 层；B/C 仍按各自建议上限；总量按 `maxCandidates` 裁剪，
>   `preferWorkRatio` 决定 work 层保底名额（80×0.7=56），global 补足；`includeGlobal=false` 时 D/E 一条不进。
> - **最小闭合（假设）**：A 层的 `workTags ∪ chapterTags ∪ windowTagHints` 在 ContextPort 请求里没有独立字段，
>   按现有请求取 `tag_filter.tags ∪ extra_context_tags`；无 query 且无标签时不跑 A–E（避免「近 30 天更新」把全库带进上下文，
>   与 §5.7.1「无信号只取置顶」一致）。
> - **灰度**：新开关键 `KNOWLEDGE_RECALL_LAYERED`（`RUNTIME_FLAG_BINDINGS` 的 service-only 项，默认 `false`）；
>   关闭即回退改造前的单档 SQL（置顶 > 标签命中 > 更新时间），零行为变化；按作者 / 作品白名单放量与回滚，详见
>   [接口契约 §5.7.1](../02-技术与架构/接口契约.md#571-组装知识上下文contextport) 与 [ContextPort 服务端自调机制](./ContextPort服务端自调机制.md) §12.6。
> - **推荐端点（2026-12-22 收尾已切）**：`recommendation.service.loadPoolCandidates` 在 `KNOWLEDGE_RECALL_LAYERED` 开启且
>   `work_tags ∪ chapter_tags` 非空时复用同一 `KnowledgeRecallService`——`include_meta=true` 让 tags / search_text 与召回同一条 SQL 返回，
>   `include_character_entries=true` 保留「角色条目参与推荐」口径，80 池 / `preferWorkRatio` 0.7 / `includeGlobal` 沿用 `KNOWLEDGE_RECALL_*`；
>   命中结果只替换**候选来源**，后续打分 / 过滤 / 排序 / 冷却 / 反馈降权与响应字段不变。无标签或召回异常时回落原 `updated_at` 取满（不把全库带进推荐）。

---

### 四、API 组装流程

```text
1. build RecommendContext（前端或 BFF）
2. fetchCandidates(ctx, options) → RecommendCandidate[]
3. if empty → coldStart from recent global (limit 5)
4. rankRecommendations(candidates, ctx, { limit: 8, excludeIds })
5. if result empty && candidates.length → coldStartRank(candidates)
6. return { items, cold_start, candidate_count }
```

响应可增加调试字段（仅内部或 debug 开关）：`candidate_count`、`pool_sizes`。

---

### 五、推荐面板组件树

```text
RecommendPanel
├── RecommendPanelHeader     # 标题、条数、设置、折叠
├── RecommendToolbar         # 换一批、刷新
├── RecommendList
│   └── RecommendCard        # 标题、理由、操作
├── RecommendEmpty           # 冷启动 / 无内容引导
├── RecommendSkeleton
└── GenerationExtrasBar      # 可选：已加入生成本轮条数
```

挂载：工作台右侧上下文栏；Header「推荐」触发 `expanded=true`。

---

### 六、面板状态机

```text
                    ┌──────────────┐
                    │   collapsed  │  仅条带/角标
                    └──────┬───────┘
                           │ open / Header 点击
                           ▼
┌─────────┐  fetch   ┌──────────┐  ok   ┌─────────┐
│ opening │─────────▶│ loading  │──────▶│  ready  │◀── refresh / 换一批
└─────────┘          └────┬─────┘       └────┬────┘
                          │ fail              │ debounce text/roles
                          ▼                   │
                     ┌─────────┐              │
                     │  stale  │──有缓存───────┘
                     └─────────┘
                          │ 无缓存
                          ▼
                     ┌─────────┐
                     │  error  │ → 可 retry → loading
                     └─────────┘

ready 且 items=[] 且 cold_start → empty_cold
ready 且 items=[] 且 !cold_start → empty_hint（「继续写作以获得推荐」）
```

#### 6.1 状态定义

| 状态 | UI |
|------|-----|
| `collapsed` | 右栏收起；Header 角标显示上次 n 或小红点 |
| `opening` | 展开动画中 |
| `loading` | 骨架 3 条；保留上一版列表在背景可选（不闪空） |
| `ready` | 展示 items |
| `stale` | 展示缓存 + 弱提示「网络不稳，显示缓存」 |
| `error` | 无缓存时：插画 + 重试；不阻塞编辑器 |
| `empty_cold` | 冷启动文案 + 去录入 |
| `empty_hint` | 引导输入/选角色 |

#### 6.2 事件

| 事件 | 转换 |
|------|------|
| `OPEN` | collapsed → opening → loading → … |
| `CLOSE` | * → collapsed（保留 lastItems） |
| `CONTEXT_CHANGED` | 防抖后 loading（有 lastItems 时先 ready 显示旧数据再替换） |
| `REFRESH` / `NEXT_BATCH` | loading；NEXT_BATCH 带 `excludeIds=当前展示∪本批` |
| `CITE_SUCCESS` | 该项从列表移除或标已引用，可选补一条 |
| `ADD_GENERATION` | 写入 GenerationExtras，卡片显示「已加入」 |
| `RETRY` | error/stale → loading |

#### 6.3 防抖与竞态

- 文本：800ms；角色：300ms。  
- 请求序号 `reqId`；返回时若 `reqId !== latest` 丢弃。  
- 「换一批」重置 exclude 的策略：连续换 3 次后清空 exclude，避免挖空。

#### 6.4 角标

- `ready` 且存在 score&gt;0.5 的新 id（相对上次 collapsed 快照）→ 角标数字。  
- 打开面板后清角标。

---

### 七、RecommendCard 操作与状态

| 字段 | 说明 |
|------|------|
| `citing` | 引用请求中，按钮 loading |
| `added` | 已在 GenerationExtras |
| `cited` | 本会话已引用 |

主按钮：surface=editor 偏「引用」；roleplay 偏「加入生成」。次要始终保留「查看」。

---

### 八、验收要点

**候选集**

- [ ] 有出场角色时，其档案出现在候选并常进 Top 结果  
- [ ] work 引用不足时自动补 global，且 `candidate_count ≤ maxCandidates + hard`  
- [ ] 全库为空 → empty_cold，不报错  

**面板**

- [ ] 快速打字只触发有限次数请求（防抖 + 竞态丢弃）  
- [ ] 离线/接口失败有 stale 或 error，编辑器可继续  
- [ ] 换一批与 exclude 行为符合 §6.3  
- [ ] 加入生成后 GenerationExtrasBar 计数增加  

---

### 九、实现顺序

1. `fetchCandidates` 仅 work+scene（无 global）  
2. 面板状态机 + 骨架  
3. global 补池 + 冷启动  
4. 换一批 / 角标 / extras 条  

---

*候选集与打分分离：库查询失败时可用空候选 + cold；打分纯函数不访问 IO。*


---

## 第五部　加入生成与子图注入对接 {#part-f4-extras}

> 源分册：`推荐加入生成与子图注入对接.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-F/`）

### 一、目标

用户在推荐面板点击 **「加入生成」** 后，下一次（或当前排队中的）写作/角色生成应把对应条目纳入上下文，且：

1. 不绕过策略 E 的硬关系保护；  
2. 不突破 token 预算时静默丢弃低优先级扩展；  
3. 可在 `meta` 中解释「因用户勾选而纳入」。

---

### 二、会话态：GenerationExtras

前端（或 BFF）在「开始生成」前维护本轮草稿：

```ts
interface GenerationExtras {
  /** 用户从推荐加入的角色档案 id → 并入 focus/scene */
  extraFocusIds: string[];
  /** 知识库条目 id：注入为【参考素材】短摘要，不进入关系图节点也可 */
  extraEntryIds: string[];
  /** 条目上提取的 tag slug，并入 TagFilterSpec.contextTags */
  extraContextTags: string[];
  /** 展示用标题，生成前确认条 */
  labels: Record<string, string>;
}
```

| 用户操作 | 写入 |
|----------|------|
| 加入生成 · character | `extraFocusIds` |
| 加入生成 · knowledge/setting/technique… | `extraEntryIds` + 其 tags 并入 `extraContextTags` |
| 加入生成 · relation（P1） | 两端节点 id → `extraFocusIds` |
| 取消勾选 / 清空本轮 | 从数组移除 |
| 生成成功结束 | 清空 extras（或保留到用户点清除） |

持久化：前端仅 **内存/会话**，刷新页面可丢；不写 L0 图谱。任务创建时把 extras 快照写入 `ai_tasks.input_summary.knowledgePack`，仅服务端审计/重放，不作为前端持久状态。

---

### 三、扩展 BuildSubgraphInjectInput

```ts
interface BuildSubgraphInjectInput {
  workId: string;
  taskType: 'scene_write' | 'roleplay' | 'plot_derive' | 'duet';
  sceneIds: string[];
  focusIds?: string[];
  maxChars?: number;
  maxNodes?: number;
  maxEdges?: number;
  includeArc?: boolean;
  graphVersion?: string;

  /** 推荐/用户显式追加 */
  extraFocusIds?: string[];
  extraEntryIds?: string[];
  /** 与 TagFilterSpec 合并 */
  contextTags?: string[];
  tagFilter?: {
    tags?: string[];
    mode?: 'none' | 'any' | 'all' | 'boost_only';
    protectHardNeighbors?: boolean;
  };

  /** 可选：已算好的素材摘要，避免注入层再查库 */
  extraEntrySnippets?: Array<{
    id: string;
    title: string;
    type: string;
    preview: string;
  }>;
}
```

合并规则（阶段 2 前）：

```text
sceneIds  = unique(sceneIds ∪ extraFocusIds ∩ characterIds)
focusIds  = unique(focusIds ∪ extraFocusIds)
contextTags = unique(contextTags ∪ tagFilter.tags ∪ from entries)
```

`extraFocusIds` 中非角色 id 忽略或仅用于素材。

---

### 四、流水线中的位置

```text
输入合并（scene/focus/tags）
  → 策略 E 抽取
  → 3.5 标签 boost（contextTags → boost_only）
  → P0–P3 截断（种子含 extraFocus，不可删）
  → 人设压缩
  → 【参考素材】块：extraEntrySnippets（预算内）
  → 序列化 + 预算降级
```

#### 4.1 参考素材块（序列化增量）

在关系块之后、硬禁止之前（有则输出）：

```text
【参考素材】（用户点选，请合理参考，勿逐字照抄）
- 《{title}》({type})：{preview}
```

预算不够时：先丢 reference 素材块，再按原降级阶梯砍关系；**不先砍用户 extraFocus 人设**。

#### 4.2 meta 增补

```ts
meta: {
  // ...existing
  userExtraFocusIds: string[];
  userExtraEntryIds: string[];
  includedExtraEntryIds: string[];  // 实际写入 Prompt 的
  droppedExtraEntryIds: string[];   // 因预算丢掉的
}
```

---

### 五、生成前确认条（UI）

```
将带入：林远（角色）、北境灵气设定（设定）  [更改]    [开始生成]
```

- 来自 `GenerationExtras.labels`  
- 「更改」打开推荐面板已选列表  
- 无 extras 时隐藏整条，不打断原生成按钮

---

### 六、与 cite 的区别

| | 引用到作品 | 加入生成 |
|--|------------|----------|
| 持久 | 是，写引用关系 | 否，仅本轮 |
| 正文 | 可选插入提及/笔记 | 不自动改正文 |
| 注入 | 不直接改 Prompt | 进入 focus/素材块 |

可同时做：先「加入生成」再「引用」；互不覆盖。

---

### 七、验收

- [ ] 只加入角色时，注入 focus 含该 id，且策略 E 仍带其 P0/P1 边  
- [ ] 只加入设定条目时，Prompt 出现【参考素材】且可不出现在关系图节点中  
- [ ] 预算极小时 meta.droppedExtraEntryIds 有值，生成仍成功  
- [ ] 清空 extras 后下一次生成不再带入  
- [ ] 打分模块 `rankRecommendations` 与面板 exclude/换一批联调通过  

---

*实现时同步改注入服务入参校验与前端 GenerationExtras store。*

---

### 八、评审记录

> 评审日期：2026-12-02｜评审人：代理评审（AI 助手）｜维护人确认：2026-12-02｜结论：通过（有条件）

- 与 [M-Rec-1 档案](../04-功能交付档案/M-Rec-1-智能推荐/README.md) 一并评审，提交 `b46f513`；`GenerationExtras` 的字段、合并规则、参考素材块与预算降级一致。
- **修正**：前端 `GenerationExtras` 只是会话态；任务创建时快照写 `input_summary.knowledgePack`，仅服务端审计/重放，不复用为前端持久状态。
- 条件：注入服务入参校验需接受 `extraFocusIds` / `extraEntryIds` / `contextTags`，并对非法 id 幂等忽略。
- 条件：预算不足先丢参考素材，不先丢用户显式 `extraFocus`；`meta` 必须记录实际写入与丢弃的条目。


---

## 第六部　验收用例 {#part-f5-acceptance}

> 源分册：`工作台智能推荐验收用例.md`（N2 并入；原文快照见 `_archive/knowledge-cluster/2026-12-21-n2-F/`）

### 一、候选集与打分

#### TC-REC-001 出场角色硬召回

- **Given** 场景角色 id=C1 有档案；库中另有无关条目  
- **When** `POST .../recommend` 带 `scene_character_ids:[C1]`  
- **Then** 候选含 C1；Top 结果中 C1 出现或 score 明显高于无关项

#### TC-REC-002 本作品优先

- **Given** 作品 W 引用条目 A（标签命中）；全局有 B（同标签但未引用）  
- **When** 推荐  
- **Then** 在分数接近时 A 不劣于 B；`candidate_count` 中 work 来源占优（调试字段可选）

#### TC-REC-003 全局补足

- **Given** 作品引用不足 5 条  
- **When** 推荐  
- **Then** 结果可来自全局库；非空（若作者库非空）

#### TC-REC-004 上限

- **Given** 作者库 > 200 条  
- **When** 组装候选  
- **Then** 软候选 ≤ 80 + 硬召回；接口耗时可接受（约定 p95 目标由实现填）

#### TC-REC-005 标签重叠理由

- **Given** 章节 tags 含「权谋」；条目 A tags 含「权谋」  
- **When** 推荐  
- **Then** A 的 reason 可匹配「权谋」相关文案

#### TC-REC-006 近期引用降权

- **Given** 刚引用过条目 A  
- **When** 再次推荐且 `recent_ref_ids` 含 A  
- **Then** A 不在 Top 或 score 明显下降

#### TC-REC-007 低分截断

- **Given** 文本窗口与库完全无关  
- **When** 打分  
- **Then** 无强凑高分项；走 cold_start 或 empty_hint

#### TC-REC-008 冷启动

- **Given** 无标签无角色无文本  
- **When** 推荐  
- **Then** `cold_start=true` 或展示最近素材文案；可点录入

---

### 二、API 与 Fail-open

#### TC-REC-010 成功响应形状

- **Then** items 含 id/title/reason/actions；code=0

#### TC-REC-011 打分服务异常

- **Given** 下游超时  
- **When** 推荐  
- **Then** 不 5xx 阻断页；返回空列表或 stale；编辑器可输入

#### TC-REC-012 exclude 换一批

- **Given** 第一批 ids=L1  
- **When** 请求带 `exclude_ids=L1`  
- **Then** 结果与 L1 无交集（候选足够时）

#### TC-REC-013 换三批后重置

- **Given** 连续换一批 3 次  
- **When** 第 4 次  
- **Then** exclude 策略按产品约定放宽，避免挖空

---

### 三、面板状态机

#### TC-UI-001 打开加载

- **Given** collapsed  
- **When** 点 Header「推荐」  
- **Then** loading 骨架 → ready 列表

#### TC-UI-002 防抖

- **Given** 面板打开  
- **When** 1s 内连续输入 20 字  
- **Then** recommend 请求次数 ≤ 3（实现可调，须明显小于按键数）

#### TC-UI-003 竞态丢弃

- **Given** 慢请求 R1 与快请求 R2  
- **When** R2 先返回 R1 后返回  
- **Then** 界面展示 R2 结果

#### TC-UI-004 stale

- **Given** 有缓存且网络失败  
- **When** 刷新  
- **Then** 显示缓存 + 弱提示

#### TC-UI-005 角标

- **Given** 收起后面有高分新推荐  
- **When** 后台刷新完成  
- **Then** Header 角标；打开后面板清角标

#### TC-UI-006 引用成功

- **When** 点引用成功  
- **Then** Toast；该项移除或标已引用；可选补位

#### TC-UI-007 加入生成

- **When** 点加入生成  
- **Then** 卡片「已加入」；GenerationExtras 含该 id；确认条可见

---

### 四、与注入对接

#### TC-INJ-001 角色加入 focus

- **Given** 加入生成角色 C1  
- **When** 发起 scene_write 注入  
- **Then** `extraFocusIds` 含 C1；子图种子含 C1

#### TC-INJ-002 设定进参考素材

- **Given** 加入生成 setting 条目 S  
- **When** 注入  
- **Then** Prompt 含【参考素材】与 S 标题/preview；meta.includedExtraEntryIds 含 S

#### TC-INJ-003 预算丢弃

- **Given** maxChars 极小且 extras 多  
- **When** 注入  
- **Then** 生成成功；droppedExtraEntryIds 可非空；focus 人设优先于素材块

#### TC-INJ-004 清空

- **Given** 本轮已加入 extras  
- **When** 用户清空或生成结束策略清空  
- **Then** 下一轮注入不再带旧 extras

---

### 五、布局避让（与抽屉）

> **状态：已实现（2026-12-21）**：TC-LAY-001~003 已可在 `tests/e2e/layout-avoidance.spec.ts` 直接执行
> （1280 互斥让路与恢复、1100 窄屏非模态浮层且编辑器可输入、编辑器实宽 480 断言）。

#### TC-LAY-001 互斥或让路

- **Given** 推荐面板展开  
- **When** 打开知识库抽屉  
- **Then** 符合《布局避让》策略（默认：抽屉打开时推荐自动收为条带，或并排不重叠正文到不可用）

#### TC-LAY-002 窄屏

- **Given** 宽度 &lt; 1280  
- **When** 打开推荐或抽屉  
- **Then** 使用浮层/遮罩，编辑器仍可聚焦输入

#### TC-LAY-003 关闭恢复

- **When** 关闭抽屉  
- **Then** 推荐面板恢复用户上次展开偏好（若策略为临时让路）

---

### 六、优先级

| 前缀 | 范围 | 优先级 |
|------|------|--------|
| TC-REC-00x | 候选与打分 | P0 |
| TC-REC-01x | API | P0 |
| TC-UI | 面板 | P0 |
| TC-INJ | 注入 | P1 |
| TC-LAY | 布局 | P1 |

