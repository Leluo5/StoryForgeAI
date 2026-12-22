# 功能域评估 · AI 与 Agent 平台

> 版本：v1.0 · 日期：2026-12-23 · 结论：有条件通过
> 基线：`main` @ `59bbb23`
> 范围：AI 任务基座、模型接入与模型管理、Agent 管理、工具注册与绑定、工作流、多平台 Agent 协同、ArkClaw 与提示词 Provider
> 关联：[功能域评估总览](./README.md)、[AI 模型接入](../../02-技术与架构/AI模型接入.md)、[M3a AI 创作基座](../../04-功能交付档案/M3a-AI创作基座/README.md)、[M3b Agent 与工具](../../04-功能交付档案/M3b-Agent与工具/README.md)、[F11 多平台 Agent 协同](../../04-功能交付档案/F11-多平台Agent协同/README.md)、[文档中心](../../README.md)

## 一、评估结论

AI 与 Agent 平台的主干已完整落地：AI 任务队列与 SSE、模型注册与 Provider、Agent 配置/版本/分组/生命周期、工具注册与绑定、工作流管理、Flowise/FastGPT/n8n/Coze 协同通道与 ArkClaw 集成均有代码与测试。结论为有条件通过：真实模型与外部平台联调尚未在生产凭据下验证；工作流当前只支持 Coze 平台；站点配置中的 LLM 与外部平台凭据以明文 JSONB 存储，需按既定风险决策持续管理。

## 二、能力现状

| 能力 | 现状 | 主要证据 |
| --- | --- | --- |
| AI 任务基座 | 任务创建、队列、Worker、SSE 进度、幂等、重试与消费 | [ai-task.controller.ts](../../../apps/api/src/ai/ai-task.controller.ts)、[ai-task.processor.ts](../../../apps/api/src/ai/ai-task.processor.ts) |
| 模型与 Provider | OpenAI 兼容、Anthropic、DeepSeek、Coze、Flowise、Mock 等模型注册；站点级模型配置 | [model.controller.ts:40](../../../apps/api/src/model/model.controller.ts#L40)、[model-config.ts](../../../apps/api/src/agent/model-config.ts) |
| Agent 管理 | Agent CRUD、版本、回滚、归档、恢复、分组、角色化创建与供给 | [agent.controller.ts:44](../../../apps/api/src/agent/agent.controller.ts#L44)、[agent-lifecycle.controller.ts:33](../../../apps/api/src/agent/agent-lifecycle.controller.ts#L33)、[agent-provision.controller.ts:47](../../../apps/api/src/agent/agent-provision.controller.ts#L47) |
| 工具注册与绑定 | 写作工具与知识库工具注册、Agent 绑定、工具停用与模型参数 | [agent.controller.ts:93](../../../apps/api/src/agent/agent.controller.ts#L93)、[knowledge-tools.controller.ts](../../../apps/api/src/knowledge/knowledge-tools.controller.ts) |
| 工作流 | 工作流 CRUD、归档/恢复、版本与回滚、运行与运行任务查询 | [workflow.controller.ts:60](../../../apps/api/src/workflow/workflow.controller.ts#L60)、[workflows-page.tsx](../../../apps/web/src/agent/workflows-page.tsx) |
| 多平台 Agent 协同 | Flowise、Coze 通道；FastGPT 检索；n8n 归档；任务写回与可撤销字段 | [collab.module.ts](../../../apps/api/src/collab/collab.module.ts)、[collab-readiness.service.ts:24](../../../apps/api/src/collab/collab-readiness.service.ts#L24) |
| ArkClaw 集成 | A2A 请求转发；未配置 Endpoint 时返回 503；提供验证页 | [arkclaw.controller.ts](../../../apps/api/src/arkclaw/arkclaw.controller.ts)、[arkclaw.service.test.ts:55](../../../apps/api/src/arkclaw/arkclaw.service.test.ts#L55) |
| 提示词与上下文 | 角色、剧情、知识、选区等 Provider 与提示词适配；模型回退链 | [ai-model.provider.ts](../../../apps/api/src/ai/ai-model.provider.ts)、[plot-model.provider.ts](../../../apps/api/src/plot/plot-model.provider.ts) |

## 三、主要缺口与风险

1. **风险：高。真实模型与外部平台未联调。** 本地与测试环境在缺少凭据时回退到 Mock；Flowise、FastGPT、n8n、Coze 与 ArkClaw 的连通性只在替身或单测中验证。上线前需要真实凭据的最小冒烟与超时、限流、错误回退记录。
2. **风险：中。工作流平台当前仅支持 Coze。** 工作流实体、页面与运行入口以 Coze 为主，平台枚举未扩展到其他通道；若产品期望多平台工作流，需要先扩展契约、适配器与运行路由。
3. **风险：中。外部平台凭据明文入库。** [site-config.service.ts:14](../../../apps/api/src/site-config/site-config.service.ts#L14) 明确将 `llm_config` 与 `platform_credentials` 的 API Key、PAT 等完整写入 JSONB，属于已记录的用户决策；需要确保数据库访问、备份与日志脱敏对此有配套约束。
4. **风险：中。Agent 初始化与工具权限边界依赖配置。** 角色 Agent 不可绑定知识库工具、系统工具与作者工具的解析顺序均由服务层约定；多作者部署下需核对每个工具绑定与 Agent 归属是否满足隔离。
5. **边界：** 协同时的编排与写回遵循“只写白名单字段、可撤销”；任务失败与重试通过 AI 任务队列；`ArkClaw` 未配置时不阻断其他功能，仅自身请求返回 503。
6. **验证缺口：** 依赖数据库与 Redis 的 API 测试、浏览器 E2E 本轮未复跑；Web 全量中 1 个性能门禁用例失败位于批注域，与本域无直接关系。

## 四、测试与验证回执

- 本域 API 测试覆盖 AI 任务、模型配置、Agent 版本/分组/生命周期/初始化、协作通道与 ArkClaw 服务；Web 侧覆盖智能体页、模型页、工作流页与协作面板。
- 本轮 Web 全量 281 个文件 2127 例，2126 通过、1 例为批注域性能门禁失败；本域相关用例在通过范围内。
- 契约全量 49 个文件 537 例通过；`@storyforge/api` 与 `@storyforge/web` 类型检查通过。
- 真实模型调用、真实外部平台联调、API 真实数据库测试与浏览器 E2E 未在本机复跑。

## 五、建议动作

1. 建立外部平台接入检查表：凭据、连通性、超时/重试、限流、降级与审计逐项留回执；至少完成一次真实模型生成与一次 Flowise/FastGPT/n8n 冒烟。
2. 明确工作流平台路线：若只支持 Coze，在 UI 与契约中显式标注；若要扩展多平台，先设计平台适配层与迁移。
3. 对站点配置凭据制定存储与运维规则：数据库权限收紧、备份加密或脱敏、日志禁止回显；把“明文存储风险”作为上线决策项保留。
4. 补充多作者场景的 Agent/工具权限测试，覆盖跨作者访问、角色 Agent 工具限制与停用工具返回 409。

## 六、评审记录

| 日期 | 评审人 | 意见 | 处理 |
| --- | --- | --- | --- |
| 2026-12-23 | 维护人（自评） | 初稿完成；平台骨架完整，外部联调与凭据治理待补 | 已登记 6 项风险与测试回执 |
