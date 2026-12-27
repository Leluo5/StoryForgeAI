# RA-0 数据审计报告（T01 / G0 门禁）

> 日期：2026-12-08 · 状态：已执行（G0 通过）
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 关联：[RA-0 技术方案 §2.4](../02-技术与架构/已交付技术设计-卷T1-角色技术.md#part-t1-ra0-tech)、[RA-0 任务规划 T01](../02-技术与架构/已交付技术设计-卷T1-角色技术.md#part-t1-ra0-plan)、[ADR-0004](../02-技术与架构/架构决策记录/0004-角色档案双层模型与身份映射决策.md)
> 执行方式：`scripts/ra0-character-audit.sql` 全量执行（只读查询），7 组查询 + 3 组补充查询全部返回结果。

---

## 〇、结论先行

| 项 | 结论 | 对 RA-0 的影响 |
| --- | --- | --- |
| `characters` 规模 | 102 行 / 2 个有角色的作品（全库 6 作品） | 小体量，迁移无锁风险 |
| 同名风险 | `duplicate_name_rows = 0`，无同名组 | 不禁止按姓名核对，但回填仍只用 id/legacy 映射 |
| 字段超长 | `name>60` = 0 行（最大 6）、`identity>80` = 0 行（最大 54） | 链接时无截断压力，`truncated_fields` 路径可纯用例覆盖 |
| `role_agent_bindings` / `flow_progress` | 均 0 行 | 判定半死兼容表，RA-0 不重建其主键（与 ADR-0004 决策 5 一致） |
| `ai_agents.role_id` 非空 | **0 行**，`unresolved = 0` | **G4 天然满足**：无待回填、无未匹配 |
| `legacy_id_map`（character 域） | 100 条，`mapped_to_existing_character = 100`（100%） | 映射可信，T06 可直接消费 |
| 知识库 `character` 条目 | 0 行（global 库 2000 条均为其他类型） | 链接功能上线初期无可链接来源；不影响 `detached` 基线 |

**G0 判定：通过。** 未匹配清单为 0 条，无需人工映射即可进入 T02（迁移）。

---

## 一、审计环境与数据来源

| 项 | 值 |
| --- | --- |
| 数据库 | 本地开发库 `storyforge`（Docker `storyforge-postgres-1`，端口 5433） |
| 执行时间 | 2026-12-08 |
| 脚本 | `scripts/ra0-character-audit.sql`（7 组只读查询） |
| 原始输出 | 会话留存，关键数字已录入本报告 |

> 【声明】项目尚未上线，**无生产库可审计**；本报告以本地开发库为存量真源，属任务规划 §七 风险表「生产数据不可用」的既定情形。开发库含 M3c-2 性能验收 seed（单作品 100 角色）与手工数据，规模结构可代表当前形态；正式上线后需按 §2.4 重跑一次核对。
>
> 附带发现：库存在 PG collation 版本告警（2.41 vs 2.36），与本审计无关，建议后续执行 `ALTER DATABASE storyforge REFRESH COLLATION VERSION` 消除。

---

## 二、审计输出逐条回答

### 2.1 `characters` 总量、分布、同名与长度

| 指标 | 行数 | 样本/说明 |
| --- | --- | --- |
| `total_characters` | **102** | — |
| `total_works`（有角色的作品） | **2** | 全库 `works` 共 6 个 |
| 按作品分布 | 100 / 2 | `2e6d3051-663c-5c46-b45d-6877ba9d02c6` → 100（M3c-2 性能验收 seed）；`297fbc16-d511-4337-9599-eadfb0d9550a` → 2 |
| 同名组数量 | **0** | `GROUP BY work_id, name_key HAVING count(*)>1` 返回空 |
| `name` > 60 行数 | **0** | `name` 最大长度 6 |
| `identity` > 80 行数 | **0** | `identity` 最大长度 54 |
| 状态分布 | active 102 | 无 archived/deleted |

### 2.2 `role_agent_bindings` 与 `flow_progress`

| 表 | 总量 | 直接匹配 | 未匹配 |
| --- | --- | --- | --- |
| `role_agent_bindings` | **0** | 0 | 0 |
| `flow_progress` | **0** | 0 | 0 |

**判定：半死兼容表确认。** 两表当前无任何 INSERT（与技术方案 §2.3 一致），RA-0 不改其主键、不建回填；后续如复活需单独立项。

### 2.3 `ai_agents.role_id` 匹配率

| 指标 | 行数 |
| --- | --- |
| `role_id` 非空行数 | **0** |
| 直接匹配（`characters.id`） | 0 |
| legacy 匹配（`legacy_id_map`） | 0 |
| **未匹配（unresolved）** | **0** |

未匹配清单查询（LIMIT 200）返回 **0 行**，已导出 `RA-0-未匹配清单.csv`（仅表头，即空清单）。

`ai_agents` kind 分布（25 行，全部 `role_id IS NULL`）：

| kind | 总量 | 带 `role_id` |
| --- | --- | --- |
| `tool_agent` | 12 | 0 |
| `flow_step_agent` | 11 | 0 |
| `role_agent` | 1 | 0 |
| `legacy` | 1 | 0 |

样本（两条特殊 kind，均无 `role_id`）：

- `31a90e4a-…`｜章节续写助手｜`legacy`｜无项目
- `a9111111-…`｜Flowise 协同演示 Agent｜`role_agent`｜`project_id=297fbc16-…`

**含义**：`ai_agents.role_id` 是一条**从未被写入过**的路径，G4 无需数据迁移即可满足；T06 的实际工作收敛为「新写入改为 `character_id` + 未匹配清单机制」。

### 2.4 知识库 `character` 条目

| 维度 | 行数 |
| --- | --- |
| `entry_type='character'` 且未删 | **0** |
| global / work 分布 | 无数据 |
| `structure_status='ready'` 占比 | 无数据 |
| `name>60` / `identity>80` | 无数据 |

global 库共 2000 条未删条目，均非 `character` 类型（详见 M3c-3 知识库）。

**含义**：链接功能（`linked` 模式）在当前库无可用来源，`detached` 基线是唯一活跃路径；`linked` 的 e2e 需测试侧自造全局 character 条目。

### 2.5 `legacy_id_map`（character 域）覆盖率

| 指标 | 行数 |
| --- | --- |
| `mappings` | **100** |
| `mapped_to_existing_character` | **100**（100%） |

**含义**：映射全部指向现存角色，无悬空映射，T06 回填可直接消费，无需先修映射（判读提示 5 未触发）。

---

## 三、判读提示对照

| # | 提示 | 本轮结果 | 是否触发 |
| --- | --- | --- | --- |
| 1 | bindings / progress `total=0` → 半死表 | 两表均 0 | ✅ 触发：不重建主键 |
| 2 | `ai_agents.unresolved > 0` → 不得开 G4 | `unresolved = 0` | ❌ 未触发：G4 无阻塞 |
| 3 | 全局 character `name_over_60`/`identity_over_80` > 0 → 链接须覆盖 | 无 character 条目 | ❌ 未触发 |
| 4 | `duplicate_name_rows` 高 → 禁止姓名回填 | 0 同名组 | ❌ 未触发（但规则不变：仍只用 id/legacy 映射） |
| 5 | `mapped_to_existing_character < mappings` → 先修映射 | 100 = 100 | ❌ 未触发 |

---

## 四、产出附件

| 文件 | 内容 | 行数 |
| --- | --- | --- |
| [`RA-0-角色映射表.csv`](./RA-0-角色映射表.csv) | `project_id,role_id,character_id,source,confidence,note`；source 全为 `legacy`，confidence 1.00 | 1 表头 + 100 数据 |
| [`RA-0-未匹配清单.csv`](./RA-0-未匹配清单.csv) | `agent_id,agent_name,kind,project_id,role_id,match_source,note`；**0 条待处理** | 仅表头 |
| [`scripts/ra0-character-audit.sql`](../scripts/ra0-character-audit.sql) | 可重跑的只读审计脚本 | 7 组查询 |

映射表 100 条全部来自 `legacy_id_map`（`source=legacy`），无 `direct`/`manual` 来源（`ai_agents.role_id` 全空，无直接映射产生）。

---

## 五、对后续任务的影响

| 任务 | 影响 |
| --- | --- |
| T02 迁移 | 体量小（102 行）、无超长行、无同名冲突 → G1 风险低；`applied_mode` 列无存量行需回填 |
| T03 读取层 | 无 `linked` 来源数据 → resolver 的合并逻辑以单测/e2e 自造数据验证；性能抽查用既有 100 角色 seed |
| T06 回填 | **工作量收敛**：`role_id` 全空，无回填与未匹配处理；只需保证新写入落 `character_id` + 消费映射表的机制就位 |
| T07 验收 | R0-5（未匹配为 0 或有处理记录）已有本报告作为基线证据 |

---

## 六、遗留与后续

1. **上线后重跑**：正式环境有真实 `ai_agents.role_id` 数据时，按 §2.4 重跑本脚本并更新本报告（G4 在生产的真实判据）。
2. **collation 版本告警**：开发库待 `REFRESH COLLATION VERSION`（运维项，不阻塞 RA-0）。
3. 本报告为 G0 门禁证据，**G0 通过 → 允许进入 T02**。

---

*执行：T01（RA-0）· 2026-12-08 · 只读审计，未写任何业务表。*
