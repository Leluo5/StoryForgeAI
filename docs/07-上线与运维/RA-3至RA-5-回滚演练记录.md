# RA-3 至 RA-5 开关回滚演练记录

> 版本：v1.0 · 状态：已完成（2026-12-12）
> 项目：StoryForgeAI —— 专业小说 AI 写作软件
> 类型：验证结论（回滚演练留痕）
> 适用范围：RA-3（双层档案与绑定）/ RA-4（关系时序与出场）/ RA-5（同场编排）三个开关
> 维护：07-上线与运维｜关联：[RA-3 至 RA-5 技术方案](../02-技术与架构/角色强化设计-RA-3至RA-5.md) §一、[任务规划](../02-技术与架构/角色强化设计-RA-3至RA-5-任务规划.md) T11 / G6、[RA-0 开关灰度与回滚手册](./RA-0-开关灰度与回滚手册.md)

---

## 一、演练目的与结论

- 目的：验证 `character.bindingV2`、`character.temporalRelations`、`character.duet` 三个开关可独立关闭，关闭后行为与交付前一致、数据保留、可再次开启。
- 方法：在真实 PostgreSQL 16 测试库运行全量 API e2e（三个开关默认关闭，各套件内单独开启后逐项断言关闭态），并补充性能基准。
- 结论：**三个开关均可独立回滚，关闭后无 500、无数据删除；G6 通过**。原口径偏差 D1 已按「读接口不受开关影响」统一原则修正并关闭，见 §四。

---

## 二、三个开关的关闭态验证

| 开关 | 关闭时行为（验证结果） | 证据 |
| --- | --- | --- |
| `character.bindingV2`（`CHARACTER_BINDING_V2`） | 合并视图退化为「只读全局档案」：忽略 `work_character_bindings.overrides`，`binding_mode` 按 `global` 读取；`GET profile` / `GET profile-diff` 仍可用；`PUT profile-binding`、`POST profile-binding/rollback` 返回 404；绑定与覆盖数据保留 | `character-profile-binding.e2e-spec.ts` 7/7（含「写端点开关关闭 404、读端点不受开关影响」）；`character-ra3-ra4-integration.e2e-spec.ts` 4/4（关开关后读可用、数据保留） |
| `character.temporalRelations`（`CHARACTER_TEMPORAL_RELATIONS`） | 关系写接口（`POST/PATCH .../relations`）返回 404；关系查询忽略 `valid_range`，等价于「全时段生效」；`cast` 为读接口，不受开关影响（仍可用）；既有关系行与区间列保留 | `character-relation-temporal.e2e-spec.ts` 7/7（含「开关关闭时忽略区间」）；`character-cast.e2e-spec.ts` 5/5 |
| `character.duet`（`CHARACTER_DUET`） | 三个端点全部 404：`POST /duet/tasks`、`GET /duet/groups/:id`、`POST /duet/groups/:id/merge`；生成链路不创建 `duet_groups`；已建任务组与任务行保留 | `character-duet.e2e-spec.ts` 6/6（含「开关关闭两端点 404」）；`character-duet-merge.e2e-spec.ts` 7/7（含「开关关闭合并端点 404」） |

数据保留：三个开关只控制读写入口与读取口径，均不物理删除表行；重新开启后原数据可直接复用（绑定覆盖、关系区间、任务组与注入快照）。

---

## 三、回归与性能证据

| 项 | 结果 |
| --- | --- |
| 全量 API e2e（真实 PostgreSQL） | 41 文件 / 343 用例全绿（2026-12-12） |
| 角色绑定搜索基准 `bench/character-binding-search.bench.ts`（200 角色 / 500 关系 / 1,000 出场，预热 3 轮、计时 30 轮） | `cast` P50=11.3ms、P95=12.6ms、max=17.0ms；合并视图 P50=4.8ms、P95=7.9ms、max=8.4ms；均 ≤ 100ms，PASS |
| CI | typecheck / lint / build 全绿 |

复跑命令（cwd=`StoryForgeAI/apps/api`）：

```powershell
$env:DATABASE_URL='postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_test'
$env:NODE_ENV='test'
npx tsx bench/character-binding-search.bench.ts
```

---

## 四、口径修正记录（D1，已关闭）

| 编号 | 原表述 | 修正后 | 依据与处置 |
| --- | --- | --- | --- |
| D1 | 任务规划 §一开关表写「`character.temporalRelations` 关闭时 `cast` 端点 404」 | 「`cast` 为读接口，不受开关影响（仍可用）」 | 与 §一「读接口不受开关影响」总原则及 T06/T07 任务卡口径一致；已同步修正任务规划 §一开关表、T08 备注与 T11 实施记录，偏差关闭，无代码改动 |

---

## 五、回滚操作顺序（建议）

1. 关闭 `CHARACTER_DUET`：同场端点立即 404，写作与既有 AI 任务不受影响。
2. 关闭 `CHARACTER_TEMPORAL_RELATIONS`：关系写入口 404，查询退化为全时段，编辑器关系面板不受影响。
3. 关闭 `CHARACTER_BINDING_V2`：绑定写入口 404，资料读取退化为全局档案。
4. 三个开关互不依赖，可按上表任选顺序；数据保留，可随时重新开启。

---

*本文为 RA-3 至 RA-5 回滚演练留痕，G6 验证结论；偏差 D1 已按「读接口不受开关影响」修正并关闭。*
