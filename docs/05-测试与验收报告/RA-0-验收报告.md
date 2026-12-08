# RA-0 验收报告（T07）

- 任务：W29 RA-0 T07 全量回归与验收
- 执行日期：2026-12-09
- 前置依赖：T05（兼容适配）、T06（回填与映射消费）均已完成
- 验证方式：`pnpm run ci`（contracts build → lint → typecheck → 全量 vitest → build）+ F11 e2e + board 性能基准 + Playwright 浏览器冒烟
- 结论：**R0-1–R0-10 全绿，开关关闭/打开两组结果均达标，F11 e2e 4/4 通过，性能远优于门禁，验收通过**

## 一、CI 全量回归

| 轮次 | 范围 | 结果 |
| --- | --- | --- |
| 第一轮（提交前） | contracts → lint → typecheck → vitest → build | **Test Files 311 passed (311)；Tests 3020 passed (3020)**，测试耗时 1911s |
| 第二轮（含新增 F11 e2e，提交门禁） | 同上 | **Test Files 312 passed (312)；Tests 3024 passed (3024)**，耗时 1915s；`CI2_EXIT=0` |

覆盖的关键套件：

| 套件 | 用例 | 说明 |
| --- | --- | --- |
| `test/character-profile-linking.e2e-spec.ts` | 16 passed | R0 主回归：开关关闭/打开两组 + T04 写入分流 |
| `test/collab-writeback.e2e-spec.ts` | 4 passed（28.74s） | F11 写回/撤销 e2e（T07 新增，补 T05 风险项） |
| `src/collab/collab-writeback.service.test.ts` | 8 passed | F11 service 单测（T05） |
| `src/collab/collab-writeback-list.test.tsx` | 4 passed | 写回列表前端组件测试 |
| `character-portability.test.ts` | 8 passed | 导入导出 v3 契约（R0-6） |
| `knowledge-portability.test.ts` | 16 passed | 知识库可移植性回归 |
| `character-profile.resolver.test.ts` | 8 passed | resolver 单测：合并优先级 / 降级 / 截断（R0-8） |
| `agent-mgmt e2e` | 15 passed | T06 角色映射消费回归 |
| `tests/e2e/m3c-characters.spec.ts` | 11 passed | 浏览器冒烟（见 §四） |

## 二、R0-1–R0-10 证据矩阵

| 编号 | 判据 | 证据 | 结果 |
| --- | --- | --- | --- |
| R0-1 | 开关关闭时 `detached` 行 50 端点既有字段与改造前一致，新增可选字段不返回 | linking e2e「开关关闭」组（列表/详情无 `profile_source` 与扩展字段）+ 全量 311 文件回归无既有断言破坏；resolver 单测开关关闭时空 Map、0 额外查询 | ✅ |
| R0-2 | `linked` 行读取 = 全局档案 + 覆盖合并，覆盖清除后回落全局 | linking e2e「开关开启」组：合并优先级、`profile_source` 返回、board 六维显式 null 覆盖；`clear_overrides` 回落用例 | ✅ |
| R0-3 | 同一字段只有一个写入方；`detached` 不改全局，`linked` 不改现有列 | linking e2e 写入分流（更新 linked 资料字段只进覆盖、合并快照回写列属 §6.1 有意设计）；F11 e2e b（linked 写回只写 `profile_overrides`）；AI 候选 merge 分流单测 | ✅ |
| R0-4 | 全局档案软删/硬删后 `linked` 行仍可读，`stale=true` | linking e2e「条目软删后 stale=true 并降级到 ref 快照」；resolver 单测四种降级（来源缺失/软删/硬删/非 ready） | ✅ |
| R0-5 | `ai_agents.role_id` 回填后未匹配清单为 0 或有人工处理记录 | [RA-0 回填报告](RA-0-回填报告.md)：三段 UPDATE 幂等、未匹配 0、`legacy_id_map` 100 行与 T01 CSV 一致 | ✅ |
| R0-6 | 导入导出 v3 往返不丢来源/覆盖/快照；v1/v2 仍可导入 | `character-portability.test.ts` 8 用例 + `knowledge-portability.test.ts` 16 用例 + T28 e2e + contracts v3 契约单测 | ✅ |
| R0-7 | 200 角色 board 无 N+1，P95 ≤ 1000ms | §三 性能基准两组 PASS（关 9.6ms / 开 13.9ms）；resolver 单测开启时仅 2 条批量查询 | ✅ |
| R0-8 | `identity`/`personality`/`aliases` 超限读取截断并返回 `truncated_fields`，全局原文不变 | `character-profile.resolver.test.ts`「截断规则（ADR-0004 决策 8）」：80/2000/10 截断 + `truncated_fields` 断言 | ✅ |
| R0-9 | `clear_overrides` 回落全局；`null` 保持空值，两种语义不混用 | linking e2e「clear_overrides 清除后回落，显式 null 覆盖保留到清为止」；F11 e2e a（detached 撤销按列恢复 `before_value`）与 c（`applied_mode=null` 历史行按 detached 兜底） | ✅ |
| R0-10 | 合并/归档链接角色时来源与覆盖处理正确，不产生双写 | linking e2e「合并同源 linked：目标覆盖优先、源覆盖补缺」「合并异源/与 detached：保留目标」「归档/恢复不改动 profile 三列」 | ✅ |

## 三、性能基准（R0-7）

`apps/api/bench/character-board.bench.ts`：200 角色（50 linked）预热 3 轮 + 计时 30 轮，进程内直调 `CharacterViewService.getBoard`。

| 组别 | P50 | P95 | max | 门禁 |
| --- | --- | --- | --- | --- |
| 开关关闭 | 7.8ms | 9.6ms | 16.2ms | P95 ≤ 1000ms ✅ |
| 开关开启 | 10.8ms | 13.9ms | 14.6ms | P95 ≤ 1000ms ✅ |

结果：**PASS**（两组均达标，余量约 100 倍）。

## 四、F11 写回/撤销 e2e（T07 新增）

`apps/api/test/collab-writeback.e2e-spec.ts`（真实 PostgreSQL，4/4 通过，28.74s）：

| 用例 | 覆盖判据 |
| --- | --- |
| a) detached 写回改列 `applied_mode=detached`，HTTP 撤销恢复 `before_value` 置 `reverted` | R0-9 撤销路径 |
| b) linked 写回 `applied_mode=overrides` 不动现有列，撤销后键移除回落全局 | R0-3 单写入方 |
| c) 模式切换两单 `applied_mode` 各自正确；`applied_mode=null` 历史行按 detached 兜底 | 技术方案 §9.2 模式切换用例（风险表 #8） |
| d) `GET writebacks` 列表与撤销后状态更新 | F11 列表契约 |

造数走 `CollabWritebackPort.applyWriteback`（与 handler 同一服务层，事务内），撤销走 HTTP 端点（cookie + `x-csrf-token`），避开 FastGPT/channel 外部依赖。

## 五、浏览器冒烟

`pnpm exec playwright test tests/e2e/m3c-characters.spec.ts`：**11 passed (1.5m)**，含 axe 无障碍、375–1440 响应式、键盘导航；`[T50] board=19ms filter=44ms`（100 角色 / 150 关系，目标 1s）。

## 六、提交记录

| 提交 | 内容 |
| --- | --- |
| `073be0c` test(ra0) | F11 e2e + board 性能基准（T07 测试资产） |
| 文档提交 | 验收报告 + 技术方案 §9.4 / 任务规划 §十一 / 实施顺序 W29 状态同步（T07 文档） |

## 七、结论与遗留

- **R0-1–R0-10 全绿**；开关关闭/打开两组（e2e + 性能）结果均达标；F11 e2e 补齐 T05 风险项「F11 缺 e2e」；性能远优于门禁。
- 遗留（不阻断验收，均已在技术方案风险表登记）：
  - F11 overrides 撤销一律移除键，写回前已有覆盖无法区分（T05 已知限制）；
  - preview 不产生 `profile_link_warnings`；
  - 下一步 T08：开关、灰度、回滚演练（含 `linked` 行回退切 `detached` 的快照回写）。
