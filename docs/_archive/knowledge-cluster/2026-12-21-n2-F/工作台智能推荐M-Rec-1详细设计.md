# 工作台智能推荐 M-Rec-1 详细设计

> 版本：v1.1 · 状态：冻结（M-Rec-1 实现设计权威，2026-12-02）；**2026-12-21 逻辑卷 F 入口**  
> 项目：StoryForgeAI —— 专业小说 AI 写作软件  
> 类型：产品 / 交互 / 接口 / 实现设计  
> 关联：  
> - [工作台智能推荐优化方向](./工作台智能推荐优化方向.md)（切片定义）  
> - [工作台智能推荐优化方案](./工作台智能推荐优化方案.md)（v1.0 基线史稿）  
> - [工作台推荐候选集与面板状态机](./工作台推荐候选集与面板状态机.md)  
> - [推荐加入生成与子图注入对接](./推荐加入生成与子图注入对接.md)  
> - [知识库工作台抽屉设计-方案D](./知识库工作台抽屉设计-方案D.md)  
> - [图谱子图的标签过滤设计](./图谱子图的标签过滤设计.md)  
> - [展示优化方案 §0.3](./知识库展示优化方案.md)（布局避让归属卷 E）  
> - [体系整合优化总览 §九](./知识库体系整合优化总览.md)  
> 变更：v1.1（2026-12-21）卷册化阶段 4：本文为 **逻辑卷 F** 主干；增 §〇 分册地图与权威序；正文设计结论不变。

---

## 〇、逻辑卷 F 分册地图（2026-12-21）

### 0.1 分册与权威序

| 分册 | 文件 | 角色 |
|------|------|------|
| **F0 主干（本文）** | 工作台智能推荐 M-Rec-1 详细设计 | **当前实现与接口权威**（图谱一跳、行为反馈、理由、与生成同步） |
| F1 基线史稿 | [工作台智能推荐优化方案](./工作台智能推荐优化方案.md) | v1.0 产品基线；**已被本文承接**，争议时以本文 + 代码为准 |
| F2 方向/切片 | [工作台智能推荐优化方向](./工作台智能推荐优化方向.md) | 路线与切片定义；历史优先级 |
| F3 候选与面板 | [工作台推荐候选集与面板状态机](./工作台推荐候选集与面板状态机.md) | 裁库、面板 FSM、与打分模块 |
| F4 加入生成 | [推荐加入生成与子图注入对接](./推荐加入生成与子图注入对接.md) | GenerationExtras → 注入/Context |
| F5 验收 | [工作台智能推荐验收用例](./工作台智能推荐验收用例.md) | TC 清单 |
| E4 交界 | [布局避让](./工作台推荐与知识库抽屉布局避让.md) | **壳层**（编辑器≥480、互斥）；业务状态机仍在 F |

卷册总图：[体系总览 §九](./知识库体系整合优化总览.md) · [卷册门户](./知识库-卷册门户.md)

### 0.2 冲突裁决

1. **代码 + 契约**（`recommend` API、candidates/score 模块）  
2. **本文（M-Rec-1）**  
3. 候选集/面板状态机、加入生成对接  
4. 优化方案 v1.0 / 优化方向 → 背景与史稿  

### 0.3 与卷 E / 子图 / Context

| 主题 | 归属 |
|------|------|
| 抽屉与推荐并排、最小编辑器宽 | **卷 E · E4** |
| extras → 子图种子 / 参考素材 | **F4** + 子图注入专题；写作主路径经 **ContextPort** |
| 标签 boost | 图谱标签过滤 + 本文信号；不在此复制子图全文 |

---


## 一、范围与目标

### 1.1 范围内（M-Rec-1）

| # | 能力 | 用户价值 |
|---|------|----------|
| 1 | **图谱一跳信号** | 出场角色相关设定/关系对象自动进入候选并加分 |
| 2 | **行为反馈闭环（基础）** | cite / 加入生成 / 忽略 影响后续排序，减少刷屏 |
| 3 | **理由可展开** | 主理由 + 次要信号，提升信任与可解释 |
| 4 | **生成前确认双向同步** | 面板勾选与「将带入生成」列表一致，少一步操作 |
| 5 | **查看 → 方案 D** | 打开抽屉定位条目，返回不丢推荐列表 |

### 1.2 非范围

- 语义 embedding、探索位、负反馈长期画像 → M-Rec-2/3  
- 改写注入策略 E 或 tag 硬过滤默认值  
- 跨作品推荐、全站热门  

### 1.3 成功标准（摘要）

- 场景角色变化后，其一跳关联条目稳定出现在前 8，且理由能体现「关系/关联」。  
- cite 或加入生成后，同一条目在短窗口内明显降权或不重复霸榜。  
- 生成前确认条与面板 `add_to_generation` 勾选状态双向一致。  
- 「查看」打开抽屉后关闭，推荐面板列表与滚动位置保持（或可接受的等价恢复）。  
- 任一新依赖失败均 fail-open，不阻断编辑与生成。

---

## 二、图谱一跳信号

### 2.1 定义

对 `RecommendContext.sceneCharacterIds`（及精确名匹配到的 character id）取 **L0 作者图谱上的一跳邻居**：

- 邻居节点对应的 knowledge / character 条目；  
- 可选：关系边摘要（kind=`relation`，P1 展示，M-Rec-1 以节点条目为主）。

一跳结果进入：

1. **硬召回**（`pools.hard` / `pools.scene`），不受软上限 80 挤出；  
2. **打分加分**：`character` 信号或新增 `graph` 分量。

### 2.2 数据来源

| 来源 | 说明 |
|------|------|
| 优先 | 当前会话已有的子图/snapshot 缓存（与注入流水线共享 graphVersion） |
| 其次 | 轻量接口：`GET/POST` 按 characterIds 查一跳 entry ids（limit 每角色 ≤10，总计 ≤30） |
| 失败 | 跳过一跳，回退 v1.0 仅 scene 档案本身 |

不在推荐请求内做全图遍历。

### 2.3 候选装配变更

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

### 2.4 打分变更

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

### 2.5 理由模板扩展

| 主信号 | 文案 |
|--------|------|
| graph | 与出场角色「{name}」相关（{relationType?}） |
| character | 出场角色「{name}」的档案/相关设定 |

`primaryReason`：若 graph ≥ character 且 graph ≥ 其它，优先用 graph 模板。

---

## 三、行为反馈闭环（基础）

### 3.1 事件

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

### 3.2 存储（建议）

轻量键值即可，不必上复杂特征库：

```text
rec:stat:{authorId}:{entryId} → { cite: n, addGen: n, open: n, dismiss: n, lastCiteAt }
rec:recent:{authorId}:{workId} → 最近 cite/add 的 entryId 列表（TTL 7d）
```

或复用现有 analytics 管道，推荐服务读聚合结果。

### 3.3 排序影响

在 `scoreCandidate` 之后或 `recentPenalty` 中扩展：

| 条件 | 效果 |
|------|------|
| entryId ∈ 本 work 近 24h 已 cite/add_gen | multiplier ×0.25～0.4（强降权） |
| entryId ∈ recentRefIds（已有） | 维持 ×0.3 |
| 历史 cite 高且非最近刷屏 | 微升 +0.03～0.05（可选，M-Rec-1 可只做降权） |
| dismiss 后 7 日内 | 直接不进列表或 ×0.05 |

**原则**：先做「防重复霸屏」降 gr，升权可放到 M-Rec-2。

### 3.4 请求上下文扩展

```ts
// RecommendContext 增量
recentRefIds?: string[];           // 已有
recentPositiveIds?: string[];      // 近 24h cite/add_gen（服务端可自填）
blockedIds?: string[];             // dismiss 屏蔽
```

客户端仍传 `recent_ref_ids`；服务端合并行为库后的 blocked / recentPositive。

### 3.5 API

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

## 四、理由可展开

### 4.1 响应字段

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

### 4.2 UI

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

### 4.3 生成逻辑

`primaryReason` 仍取最高信号模板；`signals` 取 breakdown 中 ≥ 阈值（如 0.3）的项，最多 3 条，按分降序。

---

## 五、生成前确认双向同步

### 5.1 状态单一来源

以会话内 `GenerationExtras` 为唯一源（见对接文档）：

```ts
extraFocusIds / extraEntryIds / labels
```

推荐面板与生成前确认条均为该状态的视图。

### 5.2 同步规则

| 操作 | 结果 |
|------|------|
| 面板点击「加入生成」 | extras 追加 id + label；确认条出现对应 chip |
| 面板取消（若已加入则按钮变「已加入/取消」） | extras 移除 |
| 确认条取消 chip | extras 移除；面板对应项恢复「加入生成」 |
| 确认条清空 | extras 清空；面板全部恢复 |
| 开始生成 | 读取 extras 写入 BuildSubgraphInjectInput；成功后按对接文档清空或保留 |

### 5.3 UI 状态

| 条目与 extras 关系 | 主按钮文案 |
|--------------------|------------|
| 未加入 | 加入生成 |
| 已加入 | 已加入（或「取消加入」） |

编辑器 surface 仍以「引用」为主按钮时，「加入生成」为次按钮；roleplay 可对调（基线已有）。

### 5.4 与推荐刷新

刷新推荐列表 **不清除** extras。已加入的 id 可在列表中高亮或置顶硬召回（基线 hard 已支持 extraIds）。

---

## 六、「查看」跳转方案 D

### 6.1 行为

1. 点击「查看」→ 打开知识库抽屉（方案 D），`scope` 优先 work，定位 `entryId`。  
2. 推荐面板：**不卸载**，仅失焦或保持右侧打开（遵循布局避让：窄屏可 overlay）。  
3. 关闭抽屉后，推荐列表数据与滚动位置保持；若期间章节切换则按基线重新请求。

### 6.2 路由 / 状态参数

```ts
openKnowledgeDrawer({
  scope: 'work' | 'author',
  workId,
  entryId,
  from: 'recommend',
});
```

`from=recommend` 供抽屉返回时埋点或「返回推荐」弱提示（可选）。

### 6.3 布局

沿用 [工作台推荐与知识库抽屉布局避让](./工作台推荐与知识库抽屉布局避让.md)：编辑器 ≥480、互斥让路、overlay。M-Rec-1 不新增布局规则。

---

## 七、接口与类型增量汇总

### 7.1 POST `/api/works/:workId/recommend`（响应增量）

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

### 7.2 POST `/api/works/:workId/recommend/events`（新增）

见 §3.5。

### 7.3 一跳查询（可选独立或内嵌）

内嵌：推荐服务在组装候选时自行查一跳。  
或：

```text
POST /api/works/:workId/graph/one-hop
{ "character_ids": ["..."], "limit_per_node": 10 }
→ { "entries": [ { "id", "title", "type", "via_character_id", "relation_type" } ] }
```

### 7.4 TS 类型（实现侧）

- `ScoreBreakdown.graph?`  
- `RecommendReason` / `reason_detail`  
- `RecommendContext.blockedIds?` / `recentPositiveIds?`  
- 候选 `GraphMeta`（内部）

契约文档 §5.6 需追加 `reason_detail` 与 events 端点说明。

---

## 八、实现顺序建议

1. **一跳硬召回 + graph 信号 max 合并**（调用方装配 + score 小改 + 理由模板）  
2. **reason_detail 响应与面板展开 UI**  
3. **GenerationExtras 与确认条 / 面板双向绑定**（多为前端）  
4. **查看 → 抽屉定位 + 面板保活**  
5. **行为事件上报 + recent 降权读路径**（可先只做 cite/add_gen → recentRefIds 增强）

每步均可独立合并，保持 fail-open。

---

## 九、验收用例（M-Rec-1 增量）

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

可并入 [工作台智能推荐验收用例](./工作台智能推荐验收用例.md) 附录。

---

## 十、风险与降级

| 风险 | 降级 |
|------|------|
| 图谱一跳延迟 | 超时跳过；先出无 graph 结果再可选二次刷新 |
| 行为库不可用 | 仅用客户端 recentRefIds |
| 理由过长 | signals 最多 3；文案模板截断 |
| 双开抽屉+推荐挤占宽度 | 严格走既有避让，不新增例外 |

---

## 十一、修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| v1.0 | 2026-11-28 | 首版：M-Rec-1 五能力详细设计、接口增量、实现顺序与验收 |

---

*M-Rec-1 做完后，推荐从「静态规则列表」变为「懂当前角色关系、能记住你刚用过什么、理由可点开看」的轻量助手，且仍不与注入抢权。*
