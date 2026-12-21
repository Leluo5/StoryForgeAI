# 子图 / 图谱 · 卷 S3 · 多 Agent 运行时

> 版本：v1.0 · 状态：**N2 合并卷**（2026-12-21）  
> 簇：子图与角色图谱  
> 源分册：多 Agent 图谱共享 · 双角色并行生成时序 · 角色关系图谱实时更新  
> 依赖注入：[卷 S2](./子图图谱-卷S2-注入流水线.md)  
> 门户：[子图与角色图谱-卷册门户](./子图与角色图谱-卷册门户.md)

---

## 卷册导读

| 部 | 锚点 | 原文件 |
|----|------|--------|
| 第一部 图谱共享 | [#part-s3-share](#part-s3-share) | 多Agent写作中的图谱共享.md |
| 第二部 并行时序 | [#part-s3-duet](#part-s3-duet) | 双角色并行生成实现时序.md |
| 第三部 实时更新 | [#part-s3-realtime](#part-s3-realtime) | 角色关系图谱实时更新策略.md |

### 冲突裁决

1. 代码（RA-5 / L0–L2）  
2. **第一部（共享层级）**  
3. 第二部（并行）· 第三部（实时）  


---

## 第一部　多 Agent 写作中的图谱共享 {#part-s3-share}

> 源分册：`多Agent写作中的图谱共享.md`（N2；快照 `_archive/subgraph-cluster/2026-12-21-n2-S3/`）

### 一、问题背景

#### 1.1 多 Agent 典型分工（StoryForgeAI）

| Agent 角色 | 职责 | 对图谱的需求 |
|------------|------|--------------|
| **角色 Agent（多个）** | 以某角色口吻对话/行动 | 读：自我中心子图 + 本人人设 |
| **场景导演 Agent** | 调度谁说话、推进场面 | 读：出场诱导子图、对立/同盟结构 |
| **剧情推衍 Agent** | 分支、冲突升级 | 读：相关冲突子图；或提议改关系 |
| **一致性检查 Agent** | 审稿、抓人设/关系崩坏 | 读：全文相关边 vs 近文 |
| **设定/知识 Agent** | 查设定与档案 | 读：节点详情，少改边 |
| **用户代言 / 主笔 Agent** | 综合润色、定稿 | 读：当前场景子图 |

核心矛盾：

- **要一致**：所有 Agent 对「谁和谁是什么关系」必须同一事实源  
- **要隔离**：每个 Agent 上下文有限，不能共享整图全文  
- **要可控**：Agent 不应私自永久改写作者的关系设定  

---

### 二、共享什么：三层状态模型

建议把「图谱相关状态」拆成三层，避免一个大泥球被所有人读写。

```text
┌──────────────────────────────────────────┐
│ L0 权威层 Authoritative Graph              │
│ character 条目 + relationships（作者资产）   │
│ 唯一写入口：用户编辑 / 明确的「应用提案」流水线 │
└──────────────────────────────────────────┘
                    ▲ 只读快照
┌──────────────────────────────────────────┐
│ L1 会话层 Session Graph Snapshot           │
│ 本轮写作会话的冻结快照（version 固定）        │
│ 所有 Agent 读同一 snapshot，保证回合内一致   │
└──────────────────────────────────────────┘
                    ▲ 按需切片
┌──────────────────────────────────────────┐
│ L2 视图层 Per-Agent Subgraph View          │
│ 各 Agent 的 promptBlock（策略 B/C/E…）      │
│ 只读；可带 agentId 水印日志                  │
└──────────────────────────────────────────┘
```

| 层级 | 可变性 | 共享范围 | 写权限 |
|------|--------|----------|--------|
| L0 | 持久、跨会话 | 全作品 | 用户 + 受控提案落地 |
| L1 | 单会话冻结 | 本会话全部 Agent | 会话开始时构建，中途默认不改 |
| L2 | 每次调用 | 单 Agent 单次调用 | 无（纯派生） |

**原则：Agent 之间不直接传「私有关系记忆」，只共享 L1 快照派生出的 L2。**

> 【注意】RA-0 后 L0 的工作图谱是 `characters + character_relations`，知识库 `character` 条目提供人设与回退；本文原写「character 条目 + relationships」是 v0 口径。首版 RA-5 只做 2 人角色 Agent「对峙」，没有导演 Agent；§1.1 的导演/推衍/一致性 Agent 是长期形态。

---

### 三、共享模式对比

#### 3.1 模式 A：中心快照 + 分发切片（推荐默认）

```text
SessionStart → build L1 snapshot
Agent_i.run() → SubgraphInject(L1, agent_i context) → L2_i → LLM
```

**优点**：强一致、易审计、实现简单  
**缺点**：会话中途用户改关系，Agent 仍见旧图（可用「刷新快照」解决）

#### 3.2 模式 B：黑板（Blackboard）共享工作区

多 Agent 把「本场临时事实」写到共享黑板（如：本章林远受伤、贺兰策暂离）：

```text
L1 关系图（稳定） + Blackboard（场景临时状态）
```

**黑板适合存**：位置、情绪、是否在场、本章临时盟约  
**黑板不适合存**：永久血缘/师徒（应回 L0）

#### 3.3 模式 C：全量图塞进每个 Agent

反模式。Token 爆、互相矛盾时更难查、日志不可读。

#### 3.4 模式 D：Agent 间聊天同步关系

反模式。关系在对话中漂移，无法与知识库对齐。

---

### 四、读路径：如何「共享」而不「复制真相」

#### 4.1 会话级共享快照

```ts
interface SessionGraphContext {
  sessionId: string;
  workId: string;
  graphVersion: string;
  snapshot: RelationGraphSnapshot;  // nodes + edges + nameIndex
  createdAt: number;
}
```

- 会话创建时：`RelationGraphSnapshotService.getSnapshot(workId)`  
- 注入到 `AgentRuntime` 的共享依赖，**所有 Agent 构造器注入同一引用**  
- 各 Agent 只调用 `buildSubgraphInject({ snapshot, sceneIds, focusIds, taskType })`

#### 4.2 按 Agent 类型绑定默认策略

| Agent | 默认策略 | focus / scene |
|-------|----------|----------------|
| 角色 Agent（林远） | B（ego） | focus=林远；scene=本场出场 |
| 角色 Agent（贺兰策） | B | focus=贺兰策；scene=同上 |
| 导演 Agent | E | scene=本场出场 |
| 推衍 Agent | E 或 C | 冲突双方 focus |
| 一致性 Agent | E 或全量边列表（截断提高） | 近文出现角色 |

同一 L1，不同 L2 → **事实同源、视角不同**。这是多 Agent 图谱共享的理想形态。

#### 4.3 交叉出场时的一致性

林远 Agent 与贺兰策 Agent 必须看到**同一条**「宿敌/兄长」边：

- 来自同一 L1 edge id  
- 序列化时 `relationLabel` 原文一致  
- 硬禁止双方对称（或中心视角各写一句，但不许一个敌对一个兄弟情深除非 label 如此）

**测试点**：双 Agent 生成对白时，抽检关系描述是否同源。

---

### 五、写路径：谁能改图谱

#### 5.1 默认禁止 Agent 直写 L0

Agent 输出中的关系变化（反目、成亲、拜师）视为 **叙事文本**，不是数据库更新。

#### 5.2 受控「关系变更提案」流水线（可选二期）

```text
Agent / 用户 暗示关系变化
    → RelationChangeProposal {
        source, target, newLabel, evidence_span, confidence
      }
    → 展示给用户确认
    → 用户确认后写入 character.relationships（L0）
    → snapshot version++
    → 可选：刷新 L1
```

**自动落库**仅建议在明确产品开关「允许 AI 维护关系表」且高置信 + 用户模板同意时开启；默认关闭。

#### 5.3 场景临时关系（黑板）

例如「本章假意结盟」：

```ts
BlackboardRelation {
  source, target, label, scope: 'chapter' | 'scene',
  expiresAtChapter?: number
}
```

- 注入时：**黑板边优先覆盖同名 L1 边的展示**（或并列：「设定上为宿敌；本章假意结盟」）  
- 过章后自动失效，不污染 L0  

适合多 Agent 共演「骗局、卧底、临时结盟」而不改作者永久设定。

---

### 六、并发与编排

#### 6.1 串行编排（推荐 MVP）

```text
导演 Agent（读 L2_E）→ 决定发言顺序
  → 角色 Agent A（读 L2_B）→ 对白
  → 角色 Agent B（读 L2_B）→ 对白
  → 一致性 Agent（读 L2 + 近文）→ 批注
  → 主笔合并
```

同一 L1，无写冲突；实现简单。

#### 6.2 并行角色 Agent

A、B 同时生成时：

- **只读共享 L1**（无锁）  
- 禁止并行写黑板同一 key（或用 merge 策略：last-write-wins + 日志）  
- 并行结果由导演/主笔合并，发现关系冲突则重跑或交用户  

#### 6.3 会话中途刷新 L1

用户编辑了角色关系：

| 策略 | 行为 |
|------|------|
| 保守（默认） | 本会话继续旧 L1，提示「关系已更新，新开对话生效」 |
| 积极 | `refreshSnapshot()`，后续 Agent 调用用新 version |
| 混合 | 刷新 L1，但保留黑板场景临时边 |

---

### 七、上下文隔离 vs 世界共享

| 应共享（世界） | 应隔离（Agent 私有） |
|----------------|----------------------|
| L0/L1 关系与人设权威 | 该角色的内心独白计划 |
| 本场出场名单 | 作者给单 Agent 的私密指令 |
| 黑板公开场景状态 | 未向用户展示的中间推理 |
| graphVersion | 采样温度、style 偏好 |

**反模式**：把角色 Agent A 的完整对话历史塞给 Agent B 当「关系来源」——会导致关系从闲聊中漂移。B 只需 L2 关系块 + 必要的公开场面摘要。

---

### 八、架构示意

```text
                    ┌─────────────────────┐
                    │ Knowledge DB (L0)    │
                    │ characters + rels    │
                    └──────────┬──────────┘
                               │ build/invalidate
                    ┌──────────▼──────────┐
                    │ Snapshot Service     │
                    │ (versioned L1)       │
                    └──────────┬──────────┘
                               │ inject into session
         ┌─────────────────────┼─────────────────────┐
         ▼                     ▼                     ▼
   ┌───────────┐         ┌───────────┐         ┌───────────┐
   │ Agent 林远 │         │ Agent 贺兰 │         │ 导演 Agent │
   │ L2 = ego  │         │ L2 = ego  │         │ L2 = E    │
   └─────┬─────┘         └─────┬─────┘         └─────┬─────┘
         │                     │                     │
         └──────────► 编排器合并 ◄─────────────────────┘
                           │
                    ┌──────▼──────┐
                    │ 可选黑板     │
                    │ 场景临时状态 │
                    └─────────────┘
```

---

### 九、Prompt 层约定（多 Agent 专用）

每个角色 Agent 的 system 中增加：

```text
你与其他角色由统一的「关系约束」知识库驱动。
你只能依据本提示中的【关系约束】理解人物关系，
不要根据猜测或其他角色可能说出的内容修改这些关系。
若场面需要与约束冲突的行为，用演技与张力表达冲突，而不是默默改写关系。
```

导演 Agent：

```text
调度时尊重【关系约束】中的敌对/师徒/亲缘；
不要安排逻辑上越界的亲密互动，除非用户明确要求戏剧反转。
```

---

### 十、风险与对策

| 风险 | 对策 |
|------|------|
| 两 Agent 关系认知不一致 | 强制同一 L1；禁止用对方私有历史当关系源 |
| 临时剧情污染永久设定 | 黑板 scope=scene/chapter；默认不写 L0 |
| 会话过长 L1 过期 | 显示 graphVersion；提供刷新 |
| Token 乘以 Agent 数爆炸 | 严格 L2 切片；并行时仍各自小块 |
| 提案刷屏 | 关系变更提案合并去重，批量确认 |
| 检查 Agent 与生成 Agent 争辩 | 检查只读；结果以批注形式给用户，不直接改文除非用户点应用 |

---

### 十一、落地阶段建议

#### Phase 1（MVP）

- 会话绑定只读 L1 快照  
- 多 Agent 均经 `SubgraphInjectFacade` 取 L2  
- 角色 Agent 用策略 B，导演用 E  
- 无写回、无黑板  

#### Phase 2

- 场景黑板（在场、临时盟约）  
- 用户确认式关系变更提案  
- 会话内刷新快照  

#### Phase 3

- 一致性 Agent 自动扫关系违反  
- 提案与剧情树/章节绑定  
- 多作品/多线图谱命名空间  

---

### 十二、结论

多 Agent 写作中的图谱共享，本质不是「把一张大图复制给每个人」，而是：

1. **L0 作者权威、单一写入口**  
2. **L1 会话级冻结快照，全员只读共享**  
3. **L2 按 Agent 职责切片，同源不同视角**  
4. **场景临时事实走黑板，不污染永久关系**  
5. **关系变更必须用户可见、可确认**  

这样既保证群戏关系一致，又控制 token 与幻觉，并与现有子图注入流水线自然衔接。

---

### 十三、修订记录

| 版本 | 日期 | 变更说明 |
|------|------|----------|
| v1.0 | 2026-11-25 | 初版：三层状态、共享模式、读写路径、编排与落地阶段 |
| v1.1 | 2026-12-02 | 补 RA-0 主数据口径与首版 RA-5 范围；补评审记录 |

---

*下一步可输出：SessionGraphContext 的 TypeScript 类型与 AgentRuntime 注入示意，或「双角色并行生成」的时序图（实现级）。*

---

### 十四、评审记录

> 评审日期：2026-12-02｜评审人：代理评审（AI 助手）｜维护人确认：2026-12-02｜结论：通过（有条件）

- 三层模型（L0 权威 / L1 会话冻结 / L2 每 Agent 切片）与 RA-5「同一 graphVersion、独立记忆与卡片」一致。
- **修正一**：L0 原写「character 条目 + relationships」；RA-0 后工作图谱为 `characters + character_relations`，知识库 `character` 提供人设与回退，不能双写。
- **修正二**：首版 RA-5 只做 2 人角色 Agent 对峙，没有导演/推衍/一致性 Agent；§1.1 是长期形态。
- 条件：`SessionGraphContext` 目前是设计接口，代码中不存在；RA-5 落地时先补 `graphVersion` 与 `duet_groups.graph_version` 的映射。
- 条件：L2 只读，不得把 Agent 生成内容直接写 L0；临时事实走黑板，永久关系走作者确认。


---

## 第二部　双角色并行生成实现时序 {#part-s3-duet}

> 源分册：`双角色并行生成实现时序.md`（N2；快照 `_archive/subgraph-cluster/2026-12-21-n2-S3/`）

### 一、场景定义

**用户意图**：在同一场面下，让角色 A 与角色 B **同时**各生成一段对白或行动，再由编排器合并进正文。

**约束**：

1. 两人读 **同一 graphVersion** 的 L1 快照（关系一致）  
2. 各人 L2 子图按 **策略 B（自我中心）** 构建，focus 不同  
3. 并行阶段 **只读**，不写 L0、不写黑板冲突字段  
4. 飞行中的 LLM 请求 **不** 因关系保存而热替换约束  

**参与组件**：

| 组件 | 职责 |
|------|------|
| `Client` | 工作台 UI |
| `WritingGateway` | HTTP/WS 入站 |
| `SceneOrchestrator` | 编排并行与合并 |
| `SessionGraphContext` | 持有本会话 L1 引用与 version |
| `RelationGraphSnapshotService` | 缓存/构建 snapshot |
| `SubgraphInjectFacade` | 输入 → promptBlock |
| `CharacterAgentRuntime` | 组装消息并调 LLM（A/B 各一实例） |
| `MergeService` | 合并两段输出、可选冲突检测 |

> 【注意】本文的 `ParallelDuetRun` 是运行时内存/Redis 的短 TTL run；RA-5 的 `duet_groups` 是持久任务组。两者不重复存状态：`duet_groups.graph_version` 对应本文 `graphVersion`，每角色 `ai_tasks` 用 `input_summary.duetGroupId` / `input_summary.characterId` 关联；`ai_tasks` 没有 `context` 列，禁止写 `context.duetGroupId`。

---

### 二、总时序（Mermaid）

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant UI as Client
    participant GW as WritingGateway
    participant Orch as SceneOrchestrator
    participant Sess as SessionGraphContext
    participant Snap as SnapshotService
    participant Inj as SubgraphInjectFacade
    participant AgA as CharacterAgent(A)
    participant AgB as CharacterAgent(B)
    participant LLM as LLMProvider
    participant Merge as MergeService

    User->>UI: 选择角色A/B，点击「双人并行生成」
    UI->>GW: POST /scene/parallel-duet
    Note over UI,GW: { workId, sessionId, sceneIds, focusIds:[A,B], recentText, task }

    GW->>Orch: parallelDuet(cmd)

    Orch->>Sess: ensureSession(sessionId, workId)
    Sess->>Snap: getSnapshot(workId)
    alt cache hit
        Snap-->>Sess: snapshot + version
    else cache miss
        Snap->>Snap: build from DB + normalize types
        Snap-->>Sess: snapshot + version
    end
    Sess-->>Orch: lock { snapshot, graphVersion }

    par 构建 A 的注入块
        Orch->>Inj: build({ taskType:roleplay, focusIds:[A], sceneIds, snapshot })
        Inj-->>Orch: promptBlockA + metaA
    and 构建 B 的注入块
        Orch->>Inj: build({ taskType:roleplay, focusIds:[B], sceneIds, snapshot })
        Inj-->>Orch: promptBlockB + metaB
    end

    par Agent A 生成
        Orch->>AgA: run({ promptBlockA, recentText, personaA })
        AgA->>LLM: chat(messagesA)
        LLM-->>AgA: stream/textA
        AgA-->>Orch: resultA
    and Agent B 生成
        Orch->>AgB: run({ promptBlockB, recentText, personaB })
        AgB->>LLM: chat(messagesB)
        LLM-->>AgB: stream/textB
        AgB-->>Orch: resultB
    end

    Orch->>Merge: merge({ resultA, resultB, snapshot, focusIds })
    Merge-->>Orch: mergedText + warnings

    Orch-->>GW: { mergedText, parts:{A,B}, graphVersion, meta }
    GW-->>UI: 响应（或 WS 分片：A流、B流、最终合并）
    UI-->>User: 展示对白 / 插入编辑器
```

---

### 三、分阶段时序说明

#### 阶段 1：入站与参数校验（同步）

```text
POST /api/writing/parallel-duet
Body:
{
  "workId": "w_xxx",
  "sessionId": "s_xxx",
  "sceneIds": ["c_lin", "c_he", "c_chen"],
  "focusIds": ["c_lin", "c_he"],
  "recentText": "……雨夜门开……",
  "instruction": "各自说一句对峙的话",
  "stream": true
}
```

校验：`focusIds.length === 2`；focus 属于 work；sceneIds 可选补齐为至少包含 focus。

#### 阶段 2：锁定图谱版本（同步，关键）

```text
Orchestrator:
  ctx = SessionGraphContext.get(sessionId)
  // 策略 S2：编排开始时对齐最新
  snap = SnapshotService.getSnapshot(workId)  // 可能 rebuild
  ctx.lockForRun(runId, snap.version, snap)
```

此后本 `runId` 内所有 `Inj.build` / Agent **必须**使用 `ctx.snapshotFor(runId)`，禁止再读「最新缓存」以免 A、B 分到不同 version。

#### 阶段 3：并行构建 L2（可并行，CPU 轻）

```text
Promise.all([
  Inject.build({
    taskType: 'roleplay',
    focusIds: [focusIds[0]],
    sceneIds,
    snapshot: lockedSnap,
    maxEdges: 12,
    maxNodes: 8,
  }),
  Inject.build({
    taskType: 'roleplay',
    focusIds: [focusIds[1]],
    sceneIds,
    snapshot: lockedSnap,
    ...
  }),
])
```

**期望**：

- 两边边集对「A—B 关系」描述同源（同一 edge、同一 relationLabel）  
- A 的块以 A 为中心多展示邻居；B 反之  

#### 阶段 4：并行 LLM（IO 密集）

```text
Promise.all([
  AgentRuntime.runCharacter({
    characterId: A,
    system: baseRoleplaySystem + promptBlockA,
    user: instruction + recentText,
    temperature: 0.6,
  }),
  AgentRuntime.runCharacter({
    characterId: B,
    system: baseRoleplaySystem + promptBlockB,
    user: instruction + recentText,
    temperature: 0.6,
  }),
])
```

**流式（可选）**：

```text
WS event: { type: 'part_delta', role: 'A', delta: '...' }
WS event: { type: 'part_delta', role: 'B', delta: '...' }
WS event: { type: 'part_done', role: 'A', text: '...' }
WS event: { type: 'part_done', role: 'B', text: '...' }
WS event: { type: 'merged', text: '...' }
```

两路流互不阻塞；合并在 **双方 part_done** 之后。

#### 阶段 5：合并与轻量校验

```text
MergeService.merge:
  1. 格式化：
     「林远：……」
     「贺兰策：……」
  2. 可选规则检查：
     - 若 lockedSnap 中 A-B 为 enemy，输出是否出现「好兄弟」「结盟」等违规词表
     - 违规 → warnings[]，不阻断（或降级重试一次，产品定）
  3. 返回 mergedText
```

**不做**：自动写回 relationships；自动改 snapshot。

#### 阶段 6：释放运行锁

```text
ctx.unlockRun(runId)
// session 级 snapshot 是否升到 latest 由 S1/S2 策略决定；本 run 已结束
```

---

### 四、序列图（含失败分支）

```mermaid
sequenceDiagram
    participant Orch as SceneOrchestrator
    participant Snap as SnapshotService
    participant AgA as AgentA
    participant AgB as AgentB
    participant LLM as LLM

    Orch->>Snap: getSnapshot
    alt 构建失败
        Snap-->>Orch: error
        Orch-->>Orch: degrade: empty promptBlock, continue
    end

    par
        Orch->>AgA: run
        AgA->>LLM: request
        alt LLM A 失败
            LLM-->>AgA: error
            AgA-->>Orch: failA
        else 成功
            LLM-->>AgA: textA
            AgA-->>Orch: okA
        end
    and
        Orch->>AgB: run
        AgB->>LLM: request
        alt LLM B 失败
            LLM-->>AgB: error
            AgB-->>Orch: failB
        else 成功
            LLM-->>AgB: textB
            AgB-->>Orch: okB
        end
    end

    alt 双方成功
        Orch->>Orch: merge(A,B)
    else 仅一方成功
        Orch->>Orch: 返回单方 + warning 另一方失败
    else 双方失败
        Orch->>Orch: 返回错误，不写编辑器
    end
```

**原则**：图谱/注入失败 → 降级为空关系块仍生成；LLM 双失败 → 才整体失败。

---

### 五、run 级数据结构

```ts
interface ParallelDuetRun {
  runId: string;
  sessionId: string;
  workId: string;
  graphVersion: string;
  focusIds: [string, string];
  sceneIds: string[];
  promptBlockA: string;
  promptBlockB: string;
  status: 'pending' | 'generating' | 'merging' | 'done' | 'failed';
  resultA?: string;
  resultB?: string;
  mergedText?: string;
  warnings: string[];
}
```

编排器内存或 Redis（TTL 短）保存 run，便于 WS 重连与调试。

---

### 六、与实时更新策略的交叉

```text
时间线：
  t0  lock version=v3，启动并行
  t1  用户在另一页改关系 → cache 变为 v4
  t2  A/B 仍用 v3 完成生成   ✅ 本轮一致
  t3  下一轮 parallel-duet → getSnapshot → v4
```

禁止在 t1→t2 之间替换已发给 LLM 的 system 中的关系块。

---

### 七、时序上的性能要点

| 步骤 | 并行？ | 备注 |
|------|--------|------|
| getSnapshot | 否 | 两 Agent 共享一次 |
| build inject ×2 | 是 | 毫秒级 |
| LLM ×2 | 是 | 主导延迟 |
| merge | 否 | 等双方完成 |

优化：snapshot 预热；相同 `recentText` 不重复打 token 计数日志即可。

---

### 八、实现伪代码（编排核心）

```ts
async function parallelDuet(cmd: ParallelDuetCommand): Promise<ParallelDuetResult> {
  const runId = id();
  const snap = await snapshotService.getSnapshot(cmd.workId);
  const locked = sessionCtx.lockForRun(runId, snap);

  const sceneIds = unique([...(cmd.sceneIds ?? []), ...cmd.focusIds]);
  const [blockA, blockB] = await Promise.all([
    inject.build({
      taskType: 'roleplay',
      focusIds: [cmd.focusIds[0]],
      sceneIds,
      snapshot: locked.snapshot,
    }),
    inject.build({
      taskType: 'roleplay',
      focusIds: [cmd.focusIds[1]],
      sceneIds,
      snapshot: locked.snapshot,
    }),
  ]);

  const [resA, resB] = await Promise.allSettled([
    agent.run({ characterId: cmd.focusIds[0], promptBlock: blockA.promptBlock, ...cmd }),
    agent.run({ characterId: cmd.focusIds[1], promptBlock: blockB.promptBlock, ...cmd }),
  ]);

  sessionCtx.unlockRun(runId);

  const textA = resA.status === 'fulfilled' ? resA.value.text : null;
  const textB = resB.status === 'fulfilled' ? resB.value.text : null;
  if (!textA && !textB) throw new DualGenerateError('both_failed');

  const merged = mergeService.merge({
    textA, textB,
    names: [locked.snapshot.nodes.get(cmd.focusIds[0])?.name,
            locked.snapshot.nodes.get(cmd.focusIds[1])?.name],
    edgeAB: findEdge(locked.snapshot, cmd.focusIds[0], cmd.focusIds[1]),
  });

  return {
    mergedText: merged.text,
    parts: { A: textA, B: textB },
    graphVersion: locked.version,
    warnings: merged.warnings,
  };
}
```

---

### 九、测试检查点（实现验收）

| # | 用例 | 期望 |
|---|------|------|
| 1 | A-B 为 enemy，并行生成 | 两 promptBlock 含同一宿敌 label |
| 2 | 生成中修改关系为同盟 | 本轮输出仍按 enemy 约束（version 锁） |
| 3 | 仅 A 的 LLM 超时 | 返回 B 文本 + warning |
| 4 | snapshot 构建失败 | 空关系块仍尝试生成 |
| 5 | 流式模式 | 先收到双路 delta，最后 merged |
| 6 | sceneIds 含第三人 | 两人 L2 均可带与第三人的 P0/P1 边 |

---

### 十、结论

双角色并行生成的实现要点是：

1. **一次取快照，run 级锁 version**  
2. **两次 inject（不同 focus），并行 LLM**  
3. **双方完成后合并，可选关系违规 warning**  
4. **失败降级：图失败不阻断；单路 LLM 失败可半成功**  

该时序可直接映射为 `SceneOrchestrator.parallelDuet` 的实现骨架，并与现有 Snapshot / Inject / 多 Agent 共享文档一致。

---

### 十一、修订记录

| 版本 | 日期 | 变更说明 |
|------|------|----------|
| v1.0 | 2026-11-25 | 初版：总时序、分阶段、失败分支、伪代码与验收用例 |
| v1.1 | 2026-12-02 | 补 RA-5 持久组与运行时 run 的关系；补评审记录 |

---

*配套代码可落在 `SceneOrchestrator.parallelDuet` + `SessionGraphContext.lockForRun`；前端用 WS 事件 `part_delta` / `merged` 展示。*

---

### 十二、评审记录

> 评审日期：2026-12-02｜评审人：代理评审（AI 助手）｜维护人确认：2026-12-02｜结论：通过（有条件）

- 时序、同一 graphVersion、并行只读、失败按角色隔离、合并确认，与 RA-5 目标一致。
- **修正一**：`ai_tasks` 没有 `context` 列；RA-5 原写 `context.duetGroupId` 已改为 `input_summary.duetGroupId`，每角色任务另写 `input_summary.characterId`。
- **修正二**：`ParallelDuetRun` 与 `duet_groups` 分工已写明；`graphVersion` 对应 `duet_groups.graph_version`，不新增 `version_lock` 同义字段。
- 条件：`SessionGraphContext`/`SceneOrchestrator` 目前是设计接口，代码中不存在；落地前先补 `lockForRun` 与 `input_summary` 契约。
- 条件：合并必须作者确认，写回走作品锁与 revision set；L0 不被 Agent 直接改写。


---

## 第三部　角色关系图谱实时更新策略 {#part-s3-realtime}

> 源分册：`角色关系图谱实时更新策略.md`（N2；快照 `_archive/subgraph-cluster/2026-12-21-n2-S3/`）

### 一、更新要解决的三类一致性

| 层级 | 对象 | 「实时」含义 |
|------|------|----------------|
| **L0** | DB 中 character + relationships | 写入后立即成为权威真相 |
| **L1** | 会话内 Snapshot | 是否、何时跟上 L0 |
| **UI** | 角色版图可视化 | 节点/边增删改的动画与布局 |
| **L2** | 后续 Agent 调用的子图块 | 是否用到新关系 |

实时更新策略必须分别回答：**写路径、失效路径、读路径、布局路径**。

---

### 二、变更事件模型

所有更新收敛为领域事件，便于串流水线：

```ts
type GraphChangeEvent =
  | { type: 'node_upsert'; characterId: string; workId: string }
  | { type: 'node_remove'; characterId: string; workId: string }
  | { type: 'edge_upsert'; characterId: string; /* 源角色档案内 relationships 变 */ workId: string }
  | { type: 'edge_rebuild'; workId: string }  // 全量重建
  | { type: 'alias_change'; characterId: string; workId: string }; // 影响对齐
```

**触发源**：

| 来源 | 典型事件 |
|------|----------|
| 用户编辑角色档案 | node_upsert / edge_upsert |
| 拆文「提升为档案」 | node_upsert |
| 删除角色 | node_remove（级联边） |
| 改名 / 别名 | alias_change → 可能需重对齐悬空边 |
| 批量导入 | edge_rebuild（防抖后一次） |
| 关系变更提案确认 | edge_upsert |

---

### 三、L0 写路径策略

#### 3.1 单条保存（默认）

```text
用户保存 character
  → 事务写入 DB
  → 同步 normalize 该条 relationships 的 relationType（可异步）
  → 发布 GraphChangeEvent
  → 返回成功
```

**不必**在请求内重算全作品图；单作品百级节点，事件驱动增量即可。

#### 3.2 批量导入

- 导入过程中抑制逐条事件  
- 结束后发 **一次** `edge_rebuild`  
- 避免 N 次缓存击穿与版图连闪  

#### 3.3 对齐（name → id）时机

| 策略 | 说明 | 推荐 |
|------|------|------|
| 写时对齐 | 保存时解析 target | 主路径 |
| 读时对齐 | 构建 snapshot 时再解析 | 作补全 |
| 定时全量 | 夜间任务 | 可选修复悬空 |

**alias_change** 后：对该 work 做一次「悬空边重对齐」增量扫描（只扫 target 字符串命中旧名/新名的边）。

---

### 四、Snapshot（L1）更新策略

与《多 Agent 图谱共享》对齐，提供三档策略，产品可配置：

#### 4.1 策略 S1：会话冻结（最稳）

- 会话开始加载 snapshot，**中途不自动变**  
- L0 变更只更新缓存中的「最新版」，不替换当前 session 引用  
- UI 提示：「关系已更新，可刷新版图 / 新消息将使用新关系」  

**适用**：长对话、多 Agent 群戏，避免中途关系突变导致前后对白立场分裂。

#### 4.2 策略 S2：惰性刷新（推荐默认）

```text
L0 变更 → 使 work 级 cache 失效（version++）
下次 getSnapshot(workId) 或下次 Agent 调用前：
  if session.graphVersion !== latestVersion:
    可选：自动换成新 snapshot 或弹确认
```

- **Agent 调用边界**刷新：下一次续写/发言用新图  
- **同一次多 Agent 串行**：仍用进入编排时锁定的 version（编排级冻结）  

**适用**：平衡一致与实时；大多数写作场景。

#### 4.3 策略 S3：热更新（强实时）

- 事件到达即替换 session.snapshot  
- 已在飞行中的 LLM 请求不打断；仅影响后续  

**风险**：同一场戏前半旧关系、后半新关系。需配合「关系变更声明」插入系统消息。

**建议**：仅在用户显式「保存并应用到当前会话」时启用热更新。

---

### 五、缓存失效设计

```text
RelationGraphCache
  key: workId
  value: { version, snapshot, builtAt }
```

| 事件 | 动作 |
|------|------|
| node_upsert / edge_upsert / alias_change / node_remove | `invalidate(workId)` 或增量 patch |
| edge_rebuild | `invalidate` + 异步 rebuild 预热 |
| 读取未命中 | 同步 build（百节点可接受）或返回旧版 + stale 标记 |

#### 5.1 增量 patch vs 全量 rebuild

| 条件 | 策略 |
|------|------|
| 单节点人设字段变、边不变 | patch node 属性，**version 仍应增加**（人设注入要新） |
| 单角色 relationships 变 | 移除该 source 旧出边，重解析写入新边；重对齐相关悬空 |
| 节点删除 | 删节点 + 所有关联边 |
| 别名变更 | 出边不变；入边 target 重对齐 |
| 变更集合 > 阈值（如 20% 边） | 全量 rebuild 更简单 |

单作品规模下，**「失效 + 懒重建」** 往往比复杂增量更不易错；增量作为优化项。

---

### 六、前端版图（UI）实时更新

#### 6.1 推送通道

| 方案 | 说明 |
|------|------|
| WebSocket / SSE | `graph_updated { workId, version }`，客户端拉取新 snapshot 或 diff |
| 保存响应内带 version | 单页编辑够用；多标签页需广播 |
| 轮询 version | 简单兜底（30s） |

#### 6.2 局部更新与布局稳定

目标：**加边不要整图随机重排**。

```text
收到 diff:
  1. 合并 nodes/edges 到当前图数据
  2. 旧节点保留 fx/fy 或当前 x/y 作为初始位置
  3. 仅新节点：放在邻居质心或画布中心附近
  4. 短时力导向（低 alpha、少 ticks）微调
  5. 停止后写回位置缓存（localStorage / 服务端）
```

| 变更类型 | UI 行为 |
|----------|---------|
| 只改 relationLabel/type | 改色/线型，不重新布局 |
| 新增边 | 补边 + 轻量布局 |
| 新增节点 | 入场动画 + 轻量布局 |
| 删除节点 | 淡出；邻居略收缩 |
| 全量 rebuild | 可保留位置 map，按 id 回放坐标 |

#### 6.3 防抖

用户连续改同一角色关系时：

- 输入中 **300–500ms debounce** 再发保存（若自动保存）  
- 版图订阅端 **200ms debounce** 合并多次 `graph_updated`  

---

### 七、与 Agent 注入的衔接

```text
编排开始
  → lock graphVersion = session 选定版本（S2：可先 sync latest）
  → 本轮所有 Agent 共用该 version 的 snapshot
  → 编排结束
L0 若在编排中被改：不影响本轮；下一轮再读新 version
```

**用户侧反馈**：

- 保存关系成功后 toast：「已更新关系；下一次生成将生效」  
- 若策略 S3：系统插入不可见或可见约束刷新块  

**进行中的流式生成**：不中断、不热补关系块（避免半截答案前后矛盾）。

---

### 八、多标签页 / 多端

| 问题 | 策略 |
|------|------|
| 页 A 编辑，页 B 版图 | WS 广播 `graph_updated`；B 合并 diff |
| 页 A、B 同时编辑同一角色 | 乐观锁 `updated_at` 或 version；冲突提示后加载最新 |
| 离线编辑 | 暂不作为 MVP；上线后以服务端权威合并 |

---

### 九、推荐总体策略（组合）

| 环节 | 推荐 |
|------|------|
| L0 写入 | 事务保存 + 领域事件 |
| 关系类型 | 写时规则归一，失败标 other |
| 服务端缓存 | 失效优先，懒重建；热点作品可预热 |
| 会话 L1 | **S2 惰性刷新**（编排边界对齐 version） |
| 群戏长会话 | 可降级为 S1 + 手动「刷新关系」按钮 |
| 前端版图 | 事件驱动 diff + **位置保持** + 短时力导向 |
| Agent | 单轮编排锁定 version；不热改飞行中请求 |
| 批量导入 | 抑制中间事件，结束 rebuild 一次 |

---

### 十、状态机（单作品）

```text
        ┌──────────┐
        │  Clean   │ ← 缓存 version == DB
        └────┬─────┘
     变更事件 │
        ▼
        ┌──────────┐
        │  Dirty   │ ← cache 标记失效
        └────┬─────┘
     下次读取 │
        ▼
        ┌──────────┐
        │ Building │
        └────┬─────┘
       成功  │
        ▼
        ┌──────────┐
        │  Clean   │
        └──────────┘
```

Building 期间读请求：等待（短超时）或返回上一代 snapshot + `stale: true`（版图可先显示旧图角标「更新中」）。

---

### 十一、性能粗算

| 操作 | 规模假设 | 预期 |
|------|----------|------|
| 全量 build snapshot | 150 节点 / 400 边 | < 20ms 内存 |
| 增量 patch 一边 | — | < 1ms |
| 前端轻量布局 | 150 节点 | 数帧～十几帧 |
| WS 通知 | — | 可忽略 |

瓶颈通常在 **DB 读全角色**；故缓存与「仅读变更角色再 patch」有价值。

---

### 十二、失败与降级

| 情况 | 处理 |
|------|------|
| rebuild 失败 | 保留旧 cache，打错误日志；UI 提示「关系图暂时不完整」 |
| WS 断开 | 回退 version 轮询；保存响应仍带 version |
| 对齐大量悬空 | 不阻塞保存；后台任务 + 版图灰显未解析边 |
| 布局发散 | 限制 ticks；提供「重新整理布局」手动按钮 |

---

### 十三、MVP 范围

**必须：**

1. 保存后 cache invalidate  
2. 下次生成 / 打开版图时用新 snapshot  
3. 版图：整表刷新但尽量复用节点坐标  
4. Toast 说明「下次生成生效」  

**二期：**

1. WS diff 推送  
2. 真增量 patch  
3. S3 热更新 + 系统关系刷新提示  
4. 编排级 version 锁的显式 API  

---

### 十四、结论

角色关系图谱的「实时更新」不宜做成无节制的全局热重载，而应：

1. **L0 立即正确**  
2. **缓存快速失效、懒重建**  
3. **会话/编排边界对齐 version（S2）**，群戏可冻结（S1）  
4. **UI 保位置、轻布局、防抖**  
5. **Agent 不在生成中途偷换关系约束**  

这与三层图谱共享、子图注入流水线一致，能在实时性与叙事一致性之间取得稳妥平衡。

---

### 十五、修订记录

| 版本 | 日期 | 变更说明 |
|------|------|----------|
| v1.0 | 2026-11-25 | 初版：事件模型、L0/L1/UI/Agent 更新策略、缓存、布局稳定、MVP |

---

*下一步可落地：GraphChangeEvent 的服务端发布清单，或前端「坐标保持的 diff 合并」伪代码。*

