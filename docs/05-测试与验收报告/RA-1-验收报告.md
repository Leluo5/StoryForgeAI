# RA-1 人设压缩卡 · 验收报告

- 日期：2026-12-10
- 范围：任务卡 T01–T04、T06–T08（T05 集成点未就绪，顺延）
- 结论：**RC-1 / RC-2 / RC-3 / RC-4 / RC-5 / RC-6a（开关部分）/ RC-7 已验证通过；RC-6a（子图注入）、RC-6b、RC-6c 顺延**

## 一、RC 逐条判定

| 编号 | 判据 | 判定 | 证据 |
| --- | --- | --- | --- |
| RC-1 | 普通卡 80–120、焦点 ≤200、四项必填、变体追加 | 通过 | `profile-card.template.test.ts` 12 用例：普通卡四项字段、焦点卡追加语气/弧光、普通 ≤120、焦点 ≤200、截断记 `truncated_fields` |
| RC-2 | 4 人 ≤600、6 人 ≤800，按 §2.3 算例拆项 | 通过 | 新增算例用例：6 人（1 焦点 + 5 普通）卡片段 ≤520≤800；4 人（1 焦点 + 3 普通）≤380≤600；关系/记忆/硬禁止由编排层分配，模板只保证单卡上限 |
| RC-3 | 版本稳定；档案/关系/状态/弧光/变体/模板变化后版本变化并懒重建 | 通过 | 模板：同输入版本稳定、关系顺序不影响版本、状态/变体/关系变化版本变化；服务：懒生成与命中、变化后重建、并发 `ON CONFLICT` |
| RC-4 | 来源失效/关系失败/写表失败仍返回可用卡片 | 通过 | 服务测试：关系读取失败省略关系段仍返回；写表失败返回内存卡片并标 `fallback=true`，恢复后落表 |
| RC-5 | v1 不调用 LLM；模板版本与 card_version 可追溯 | 通过 | 代码审查：`profile-card.template.ts` + `character-profile-card.service.ts` 无 llm/openai/chat/completion 调用；`PROFILE_CARD_TEMPLATE_VERSION='ra1-v1'` 落 `meta.template_version` |
| RC-6a | 卡片服务 + 子图注入同一服务；开关关闭行为不变 | 部分通过 | 开关关闭回归：e2e 4 端点全部 503；**子图注入部分顺延**（T05 集成点未编码，M3c-4/子图注入未交付） |
| RC-6b | M3c-4 交付后补验 | 顺延 | M3c-4 未交付，`characterRefs` 未渲染进 prompt |
| RC-6c | M-Ed 就绪后补验 | 顺延 | M-Ed 未就绪 |
| RC-7 | 6 卡 P95 ≤50ms；200 卡 ≤1s | 通过 | 新增 P95 实测用例（预热后采样）：6 卡 P95 ≤50ms、200 卡 P95 ≤1000ms；另无 N+1 断言（6/200 卡 DB 往返 ≤10） |

## 二、测试与回归证据

| 套件 | 文件 | 结果 |
| --- | --- | --- |
| 模板单测 | `src/character/profile-card.template.test.ts` | 12 用例通过 |
| 服务单测 | `src/character/character-profile-card.service.test.ts` | 13 用例通过（含 2 个 RC-7 P95 实测） |
| 归档服务单测 | `src/character/character-profile-card-archive.service.test.ts` | 7 用例通过 |
| API e2e | `test/character-profile-card.e2e-spec.ts` | 8 用例通过（含开关关闭 503） |
| Schema e2e | `test/character-schema.e2e-spec.ts` | 10 用例通过（含 `character_profile_cards_archive` 表断言） |
| 前端组件 | `apps/web/src/character/character-profile-card-panel.test.tsx` | 9 用例通过 |
| 全量 CI | `pnpm run ci` | lint + typecheck + test + build 全绿 |

## 三、范围说明与顺延项

1. **T05（角色带入子图注入）顺延**：调研确认 `characterRefs` 从未渲染进 prompt、子图注入组件未编码，T05 保持未开始。
2. **T06 版图入口顺延**：首版仅落地角色详情入口（`CharacterProfileCardPanel` 挂载进 `character-inspector`），版图多选注入随 T05 一并顺延。
3. **RC-6b / RC-6c** 属依赖项未交付（M3c-4 / M-Ed），按任务卡要求 T07 只验可验部分。

## 四、结论

RA-1 本任务范围内的验收判据均已验证通过，测试回归全绿。RC-6a 子图注入与 RC-6b/RC-6c 待 M3c-4 与 M-Ed 交付后补验。
