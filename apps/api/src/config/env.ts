import { join } from 'node:path';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { config } from 'dotenv';
import { z } from 'zod';

config({ path: resolve(__dirname, '../../../../.env') });

// 逗号分隔白名单：'a, b ,,c' → ['a','b','c']；非字符串原样交给内层 schema 判定。
const csvList = (value: unknown) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : value;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().max(65535).default(3001),
  // M6 T01：容器内需监听 0.0.0.0（Compose 服务间通信）；本地默认仍绑 127.0.0.1，避免误暴露。
  HOST: z.string().min(1).default('127.0.0.1'),
  // M6 T01：API 进程是否内联启动 BullMQ 消费者。单机 Compose 将 api 设为 false、worker 单独消费；
  // 本地开发/测试默认 true，行为与既有 bootstrap 完全一致（不改业务链路）。
  QUEUE_WORKERS_ENABLED: z
    .enum(['true', 'false'])
    .optional()
    .default('true')
    .transform((value) => value === 'true'),
  // M6 T05：运维指标端点 /api/v1/ops/metrics 的访问令牌；未配置时端点 404（默认不暴露）。
  OPS_METRICS_TOKEN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(16).optional()
  ),
  WEB_ORIGIN: z.string().url().default('http://127.0.0.1:5173'),
  // 空值视为「未配置」：release.env 里留空的占位不应把默认值覆盖成非法 URL。
  DATABASE_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .url()
      .startsWith('postgresql://')
      .default('postgresql://storyforge:storyforge@127.0.0.1:5433/storyforge')
  ),
  REDIS_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().startsWith('redis://').default('redis://127.0.0.1:6380')
  ),
  SESSION_TTL_SECONDS: z.coerce.number().int().positive().max(2_592_000).default(604_800),
  // ── 账号与安全批次 1（T1.1 / D-4=A）：在线体验访问令牌的签名密钥 ──
  // 长度下限 32；NODE_ENV=production 缺失即启动失败（见下方 superRefine）。
  // 开发/测试允许缺省，此时 experience.service 显式降级为「进程级随机密钥」并告警，
  // 不再回退源码固定字符串（旧口径可被任意人伪造体验令牌）。
  EXPERIENCE_TOKEN_SECRET: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(32).optional()
  ),
  // ── AI 与 Agent 平台批次 1（T1.2 / D-2=B）：站点凭据应用层加密密钥 ──
  // 只从 env 读取，长度 ≥32；NODE_ENV=production 缺失即启动失败（见下方 superRefine），不留源码默认值。
  // 密文头部记录密钥版本，轮换期用 CREDENTIAL_ENCRYPTION_OLD_KEYS 双读（格式 vX:<secret>,vY:<secret>）。
  CREDENTIAL_ENCRYPTION_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(32).optional()
  ),
  CREDENTIAL_ENCRYPTION_KEY_VERSION: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().regex(/^v[0-9]{1,3}$/).default('v1')
  ),
  CREDENTIAL_ENCRYPTION_OLD_KEYS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().optional()
  ),
  // ── 账号与安全批次 1（T1.2 / D-1=B）：认证面固定窗口限流（次/分钟；0 = 关闭）──
  // 覆盖 login / login-or-register / session / logout（按 IP，登录类再按邮箱账号），
  // 访问码 verify 独立配额（EXPERIENCE_VERIFY_RATE_LIMIT_PER_MINUTE）。
  // 测试环境默认 0（关闭）：同 IP 串行跑 e2e 时计数器在 Redis 里共享，
  // 保留正配额会让后置用例被前序用例的登录次数挤占；限流用例自行覆盖配置。
  AUTH_RATE_LIMIT_PER_MINUTE: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().nonnegative().max(6000).default(process.env.NODE_ENV === 'test' ? 0 : 10)
  ),
  EXPERIENCE_VERIFY_RATE_LIMIT_PER_MINUTE: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().nonnegative().max(6000).default(process.env.NODE_ENV === 'test' ? 0 : 10)
  ),
  // ── 账号与安全批次 2（T2.1）：体验 SSE 上游（Coze）超时（毫秒，默认 120s；之前硬编码 120_000）──
  EXPERIENCE_STREAM_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  ARKCLAW_A2A_ENDPOINT: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().url().optional()
  ),
  // 06 域批次 5（T5.4）：ArkClaw A2A 调用超时（毫秒，默认 120s；之前硬编码 120_000）
  ARKCLAW_A2A_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  // P1-14 后续 · A2A 协议版本（ED4 外部问答 v1.0 = SendMessage + artifacts 取答；0.3 = message/send + status.message）
  ARKCLAW_A2A_PROTOCOL_VERSION: z.enum(['1.0', '0.3']).default('1.0'),
  // A2A message.role（各实现对取值字符串不一致，规范未统一——以对端实际报文为准，env 可调）
  ARKCLAW_A2A_ROLE: z.string().trim().min(1).max(40).default('user'),
  // A2A 鉴权请求头（完整「头名: 值」一行，如 Bearer xxx 或 X-AppKey: yyy；只进 env，不进源码 / 日志）
  ARKCLAW_A2A_AUTH_HEADER: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().trim().min(3).max(600).optional()
  ),
  // ── F11 多平台 Agent 协同（全部 optional：未配置即对应能力 configured=false） ──
  // ── M4-T7 作品文件上传落盘根目录（默认系统临时目录下 storyforge/uploads） ──
  WORK_UPLOADS_DIR: z.string().min(1).default(join(tmpdir(), 'storyforge', 'uploads')),
  FLOWISE_BASE_URL: z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional()),
  FLOWISE_API_KEY: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  FASTGPT_BASE_URL: z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional()),
  FASTGPT_API_KEY: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  FASTGPT_DATASET_ID: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  FASTGPT_SEARCH_PATH: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).default('/api/core/dataset/searchTest')),
  COZE_API_BASE: z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional()),
  COZE_PAT: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  COZE_BOT_ID: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  // ── M3c-3 知识库真实模型（T14 · M3b 关联 D19 门禁）：LLM 回退链 + OpenAI 兼容嵌入 ──
  // 凭据缺失时模块层自动回退 Mock（CI/本地不炸）；生产配置后走真实模型。
  // LLM 回退链：coze → openai → mock；provider=coze 强制 Coze，openai 强制 OpenAI，auto 自动回退。
  KNOWLEDGE_LLM_PROVIDER: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.enum(['coze', 'openai', 'auto']).default('auto')
  ),
  KNOWLEDGE_OPENAI_BASE_URL: z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional()),
  KNOWLEDGE_OPENAI_API_KEY: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  KNOWLEDGE_OPENAI_MODEL: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  KNOWLEDGE_OPENAI_EMBED_MODEL: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  KNOWLEDGE_OPENAI_EMBED_DIM: z.coerce.number().int().positive().max(8192).default(1024),
  // ── B1 章节 / 剧情真实模型（OpenAI 兼容；未配置凭据时装配层回退 Mock） ──
  // auto：有凭据走真实、缺失回退 Mock；openai：声明走真实（凭据缺失仍回退 Mock 并告警）；mock：强制 Mock。
  // 测试环境（NODE_ENV=test）装配层固定 Mock，保证 CI 不调用外部服务。
  AI_LLM_PROVIDER: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.enum(['auto', 'openai', 'mock']).default('auto')
  ),
  PLOT_LLM_PROVIDER: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.enum(['auto', 'openai', 'mock']).default('auto')
  ),
  // M4-T8 AI 建图（角色版图关系边）：独立开关，未配置凭据时装配层回退 Mock（与章节 / 剧情同口径）。
  CHARACTER_MAP_LLM_PROVIDER: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.enum(['auto', 'openai', 'mock']).default('auto')
  ),
  AI_OPENAI_BASE_URL: z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional()),
  AI_OPENAI_API_KEY: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  AI_OPENAI_MODEL: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  AI_OPENAI_TIMEOUT_MS: z.coerce.number().int().positive().max(600_000).default(120_000),
  AI_OPENAI_MAX_RETRIES: z.coerce.number().int().nonnegative().max(5).default(2),
  // M5 T04 / 06 域 T1.3：AI 任务队列并发上限（1–32，默认 8）。
  // 收口到 env schema：越界直接启动失败，不再由进程内 helper 静默收敛；空值按未配置处理。
  AI_TASK_QUEUE_CONCURRENCY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(1).max(32).default(8)
  ),
  // 06 域批次 5（T5.2）：作者级日用量上限（prompt+completion tokens / 作者 / 自然日）。
  // 0 或负数 = 关闭（不限量）。默认 0，由部署者按成本预算显式开启。
  AI_DAILY_TOKEN_LIMIT_PER_AUTHOR: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(0).default(0)
  ),
  // 06 域批次 5（T5.2）：作者级队列并发上限（queued+running 任务数 / 作者）。
  // 0 或负数 = 关闭（不限制并发）。默认 0，由部署者按队列容量显式开启。
  AI_TASK_QUEUE_CONCURRENCY_PER_AUTHOR: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(0).default(0)
  ),
  // 06 域批次 5（T5.3）：AI 任务保留清理（脚本 / 定时入口，不接请求路径）
  // 事件保留天数（默认 90）/ 终态任务保留天数（默认 180）/ 单批删除行数（默认 5000）/
  // 单轮删除上限（默认 100000，0 或负数 = 本轮不执行）
  AI_TASK_EVENTS_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),
  AI_TASK_RETENTION_DAYS: z.coerce.number().int().min(0).default(180),
  AI_RETENTION_BATCH_SIZE: z.coerce.number().int().min(1).default(5000),
  AI_RETENTION_PER_RUN_LIMIT: z.coerce.number().int().min(0).default(100_000),
  // 剧情模型名可选覆盖；未配置时复用 AI_OPENAI_MODEL。
  PLOT_OPENAI_MODEL: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  // 建图模型名可选覆盖；未配置时复用 AI_OPENAI_MODEL。
  CHARACTER_MAP_OPENAI_MODEL: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  // ── M3c-5 知识库增强开关 ──
  // KNOWLEDGE_CONTEXT_RATE_LIMIT_PER_MINUTE：ContextPort 作者级固定窗口限流（次/分钟，P0-3）。
  // 默认 30（接口契约 §5.7.1「预览刷取过频」落地口径）；0 = 关闭（测试/排障用）。
  // 仅在 KNOWLEDGE_INJECTION 开启的调用路径上生效（关闭态不调 ContextPort，零查询）。
  KNOWLEDGE_CONTEXT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().nonnegative().max(6000).default(30),
  // KNOWLEDGE_TAG_V2：双域标签新端点（POST 分域 / PATCH 治理 / merge）。
  // 生产默认关闭（按 02 §7 灰度）；测试环境默认开启以便覆盖新端点，旧端点行为不受开关影响。
  KNOWLEDGE_TAG_V2: z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? process.env.NODE_ENV === 'test'
        : value === 'true' || value === true,
    z.boolean()
  ),
  // KNOWLEDGE_INJECTION：生成前知识注入（GET /works/:workId/knowledge/injection）。
  // 生产默认关闭（按 02 §7 灰度）；测试环境默认开启以便覆盖新端点。
  KNOWLEDGE_INJECTION: z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? process.env.NODE_ENV === 'test'
        : value === 'true' || value === true,
    z.boolean()
  ),
  // KNOWLEDGE_RECALL_LAYERED：ContextPort 检索分层软召回 A–E（卷 F §3.2）。
  // false（默认，生产/测试均关）：retrieve 沿用「置顶 > 标签命中 > 更新时间」单档 SQL，行为与改造前一致；
  // true：按 A–E 五档取数并输出每层命中原因与分数，供 reference_blocks 排序。
  // 灰度：运行态开关同名键（service-only），可按作者 / 作品覆盖，关闭即回退单档。
  KNOWLEDGE_RECALL_LAYERED: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // A–E 参数（卷 F §3.4）：仅在 KNOWLEDGE_RECALL_LAYERED 开启时生效。
  // maxCandidates 单次候选上限（默认 80）；workTagLimit A 层上限（默认 40）；
  // preferWorkRatio 至少多少比例名额尝试来自 work 层（默认 0.7）；includeGlobal 是否补全局库（默认 true）。
  KNOWLEDGE_RECALL_MAX_CANDIDATES: z.coerce.number().int().min(1).max(200).default(80),
  KNOWLEDGE_RECALL_WORK_TAG_LIMIT: z.coerce.number().int().min(1).max(80).default(40),
  KNOWLEDGE_RECALL_PREFER_WORK_RATIO: z.coerce.number().min(0).max(1).default(0.7),
  KNOWLEDGE_RECALL_INCLUDE_GLOBAL: z
    .enum(['true', 'false'])
    .optional()
    .default('true')
    .transform((value) => value === 'true'),
  // CHARACTER_MAP：M4-T8 角色版图 AI 建图独立能力开关（角色版图 · 关系图谱自动生成）。
  // 生产默认关闭：POST /works/:workId/character-map/generate 与 GET .../tasks/:taskId 两端点 404
  // CHARACTER_MAP_DISABLED；测试环境默认开启以保持既有建图用例零改动，运行态可覆盖（灰度按作品）。
  // 只影响能力可见性：装配逻辑（真实 Provider / 未配凭据回落 Mock）不受开关影响。
  CHARACTER_MAP: z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? process.env.NODE_ENV === 'test'
        : value === 'true' || value === true,
    z.boolean()
  ),
  // CHARACTER_PROFILE_LINKING：RA-0 读取层（T03）角色档案双层模型合并读取开关
  // （ADR-0004 决策 4、技术方案 §5）。false（默认）：读取零额外查询、响应无
  // profile_source 与扩展字段（R0-1）；true：linked 行按「覆盖 > 全局档案 > 现有列」
  // 合并返回。显式 'true'/'false' 转布尔——不用 coerce：'false' 字符串会被 coerce 成 true。
  CHARACTER_PROFILE_LINKING: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // CHARACTER_PROFILE_CARD：RA-1 人设压缩卡读取开关（技术方案 §5）。
  // false（默认，生产灰度关闭）：卡片 4 端点返回 503，读路径沿用现有四项字段；
  // true：单卡/批量/重建/预览可用。同 LINKING：显式 'true'/'false' 转布尔。
  CHARACTER_PROFILE_CARD: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // CHARACTER_MEMORY：RA-2 角色记忆注入开关（技术方案 §五）。
  // false（默认，生产灰度关闭）：生成链路跳过注入（fail-open 返回空注入），
  // 不阻断生成；true：按预算/最近N条/降级注入角色记忆。同 LINKING：显式 'true'/'false' 转布尔。
  CHARACTER_MEMORY: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // CHARACTER_BINDING_V2：RA-3 双层来源与绑定开关（技术方案 §2）。
  // false（默认，生产灰度关闭）：合并视图退化为「只读全局档案」，写接口 404（T04 实现）；
  // true：按 binding_mode 合并「全局 + 作品覆盖」。同 MEMORY：显式 'true'/'false' 转布尔。
  CHARACTER_BINDING_V2: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // CHARACTER_TEMPORAL_RELATIONS：RA-4 关系时序开关（技术方案 §3.2/§七）。
  // false（默认，生产灰度关闭）：读路径忽略区间（返回全书视图），写路径不校验时序；
  // true：按 valid_range 生效区间过滤，写入前应用层校验 + DB 排他约束兜底。
  CHARACTER_TEMPORAL_RELATIONS: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // CHARACTER_DUET：RA-5 同场编排开关（技术方案 §4）。
  // false（默认，生产灰度关闭）：duet 端点全部 404，生成链路不创建 duet_groups；
  // true：可创建 2 人对峙任务组（每角色一条任务，各自注入记忆/卡片/关系）。
  // 同 TEMPORAL：显式 'true'/'false' 转布尔。
  CHARACTER_DUET: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // AI_SUBGRAPH_INJECTION：M3c-7 子图注入开关（技术方案 §7.3、任务规划 T01）。
  // false（默认，生产灰度关闭）：不构建子图、不写 ai_task_events，生成行为与现状一致（D14）；
  // true：AiTaskService.create 调子图服务并按预算渲染注入。同 DUET：显式 'true'/'false' 转布尔。
  AI_SUBGRAPH_INJECTION: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // RECOMMENDATION_V1：M-Rec-1 工作台智能推荐开关（技术方案 §八、任务规划 T01）。
  // false（默认，生产灰度关闭）：recommend / recommend/events 端点 404，前端不请求、不显示面板（D12）；
  // true：候选召回、行为事件与理由展开可用。同 DUET：显式 'true'/'false' 转布尔。
  RECOMMENDATION_V1: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_HOOKS：M3c-6 章末钩子开关（02 §1.3 A 组 / 任务规划 G1 汇合点）。
  // false（默认，生产灰度关闭）：hooks 端点全部 404（02 §1.3），旧路径不变；
  // true：章节钩子 CRUD 与节奏体检可用。同 DUET：显式 'true'/'false' 转布尔。
  PLOT_HOOKS: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_INFO_GAP：M3c-6 读者信息差地图开关（设计 §5.2 / 任务规划 G2 汇合点）。
  // false（默认，生产灰度关闭）：plot-facts 全部端点 404，旧路径不变；
  // true：事实 CRUD、知情事件、矩阵 / 地图 / 体检可用。同 DUET：显式 'true'/'false' 转布尔。
  PLOT_INFO_GAP: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_CAUSAL：M3c-6 因果链体检开关（因果链体检设计 §5.2 / 任务规划 G3 汇合点）。
  // false（默认，生产灰度关闭）：因果体检与连线因果修改端点 404，旧路径不变；
  // true：PATCH links/:linkId 与 causal-checkup 可用。同 DUET：显式 'true'/'false' 转布尔。
  PLOT_CAUSAL: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // CHARACTER_ARC：M3c-6 角色弧光绑定开关（角色弧光绑定设计 §5.2 / 任务规划 G4 汇合点）。
  // false（默认，生产灰度关闭）：弧光七端点 404，旧路径不变；
  // true：弧光 / 阶段 / 事件绑定 / 体检 / 节点反查可用。同 DUET：显式 'true'/'false' 转布尔。
  CHARACTER_ARC: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_TEMPLATE_APPLY：M3c-6 节拍表落树开关（节拍表落树设计 §5.2 / 任务规划 G5 汇合点）。
  // false（默认）：模板草稿四端点 404，旧 /generations 路径不变；
  // true：预览 / 读取 / 提交 / 丢弃可用。同 DUET：显式 'true'/'false' 转布尔。
  PLOT_TEMPLATE_APPLY: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_READER_FEEDBACK：M3c-6 读者反馈闭环开关（读者反馈闭环设计 §5.2 / 任务规划 G6）。
  // false（默认）：reader-signals 五端点 404；true：关联与汇总可用。
  PLOT_READER_FEEDBACK: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_DERIVE_FORK：W17 分叉推衍开关（剧情强化设计 §2.2 / §七 回滚）。
  // false（默认，生产灰度关闭）：分叉四端点 404，线性推衍与回写候选路径不变；
  // true：创建分叉 / 续推 / 并排比较 / 采纳回写可用。同 DUET：显式 'true'/'false' 转布尔。
  PLOT_DERIVE_FORK: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_DIFF_MERGE：W17 增量建树与差异合并开关（剧情强化设计 §3.2 / §七 回滚）。
  // false（默认，生产灰度关闭）：差异三端点 404，既有 /generations 自动建树不变；
  // true：章节区间解析 / 差异预览 / 事务合并可用。同 DUET：显式 'true'/'false' 转布尔。
  PLOT_DIFF_MERGE: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_NODE_HEALTH：W17 树可观测性开关（剧情强化设计 §4.2 / §七 回滚）。
  // false（默认，生产灰度关闭）：体检与手改状态两端点 404，既有路径不变；
  // true：GET 体检清单与 PATCH 节点状态可用。节点响应始终附带只读落笔状态字段（增量字段，旧页面忽略）。
  // 同 DUET：显式 'true'/'false' 转布尔。
  PLOT_NODE_HEALTH: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_NODE_DRAFT：W17 节点到正文开关（剧情强化设计 §5.2 / §七 回滚）。
  // false（默认，生产灰度关闭）：起草与接受两端点 404，既有剧情/章节链路不变；
  // true：节点可发起「起草本章」（scope='chapter'，结果只进修订集），接受后回写 source='draft' 锚点。
  // 同 DUET：显式 'true'/'false' 转布尔。
  PLOT_NODE_DRAFT: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // PLOT_CHAT_ROOM：剧情推衍聊天室服务端门禁（剧情规格闭环 T1.3 / F-06，与前端 plot.chatRoom 成对）。
  // false（默认，生产灰度关闭）：chat-rooms 七端点（房间 CRUD / step / continue / SSE）404 CHAT_ROOM_DISABLED，
  // 既有剧情树与 sync-room 读写不变；true：房间模型与推衍可用，模型仍按 CHAT_ROOM_LLM_PROVIDER 装配（缺凭据回退 Mock）。
  // 同 DUET：显式 'true'/'false' 转布尔。
  PLOT_CHAT_ROOM: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // SETTINGS_EXPERIMENTAL：实验功能设置入口（R-2，与前端 settings.experimental 成对）。
  // false（默认，生产灰度关闭）：设置页不渲染「实验功能」分组、零请求；
  // true：分组内可自助开启纯前端默认关能力（只写本机，不经服务端保存）。
  // 后端没有调用点，服务端值只经运行态 effective 快照下发（用于运行态放量 / 吊销）。同 DUET：显式 'true'/'false' 转布尔。
  SETTINGS_EXPERIMENTAL: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // KNOWLEDGE_PREVIEW：W18 T04 列表可扫读开关（知识库强化设计-P1P2 §三 / §六 回滚）。
  // false（默认，生产灰度关闭）：列表/详情不输出 preview 与 flags，字段缺省即旧行为；
  // true：服务端按 11 类条目计算 2–3 行预览与状态簇。同 DUET：显式 'true'/'false' 转布尔。
  KNOWLEDGE_PREVIEW: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // KNOWLEDGE_MERGE_SUGGESTIONS：W18 T01 条目生命周期（合并建议）开关（知识库强化设计-P1P2 §2 / §六）。
  // false（默认）：GET /knowledge/merge-suggestions 与 scan 端点 404，相似度任务不落库；
  // true：相似度任务可投递，建议进入 pending 待作者确认（只建议不自动合并）。
  KNOWLEDGE_MERGE_SUGGESTIONS: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // KNOWLEDGE_WORK_PRIVATE：W18 T06 作品私有条目开关（知识库强化设计-P1P2 §四 / §六 回滚）。
  // false（默认）：忽略 visibility='work'/home_work_id 入参，切换可见性端点 404，旧作品库行为不变；
  // true：可显式创建/切换为作品私有（默认仍是全局，私有必须显式选择）。
  KNOWLEDGE_WORK_PRIVATE: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // FEATURE_SETTINGS_PANEL：W28 功能常量与设置面板开关（技术方案 v0.2 §八灰度）。
  // false（默认，生产灰度关闭）：feature-settings 端点 404，旧 #admin 设置入口不变；
  // true：GET/PUT/DELETE 可用，前端面板只开放基础 7 项（高级 26 项 P0 只读）。同 DUET：显式 'true'/'false' 转布尔。
  FEATURE_SETTINGS_PANEL: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // W21 T09 章节导航四切片开关（章节导航强化设计 §十 风险与回滚）。
  // 全部默认关：关闭态端点 404，既有 /tree 与章节保存路径不变。
  // CHAPTER_NAV_AGGREGATE：GET /navigation 与 PATCH 章节元信息（阶段/目标字数）。
  CHAPTER_NAV_AGGREGATE: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // CHAPTER_NAV_SEARCH：GET /search 标题与正文检索。
  CHAPTER_NAV_SEARCH: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // CHAPTER_NAV_BATCH：PATCH /chapters/batch 批量移动/重命名/拆卷/合并。
  CHAPTER_NAV_BATCH: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // CHAPTER_NAV_LINKAGE：GET /chapters/:chapterId/context 剧情节点与知识引用反查。
  CHAPTER_NAV_LINKAGE: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // W19 T05 章节阶段流水线（工作台强化设计 §四）。
  // 默认关：关闭态 PATCH /chapters/:chapterId/stage 返回 404，
  // 且既有 PATCH /chapters/:chapterId/meta 的阶段写入保持 W21 的自由赋值语义。
  CHAPTER_STAGE_PIPELINE: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // W19 T08 Markdown / 大纲拖入导入（工作台强化设计 §七）。
  // 默认关：关闭态 POST /works/:workId/import/markdown 返回 404，既有上传端点不变。
  WORKBENCH_IMPORT: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // W25a 剧情 §2.8–§2.10 三开关（剧情强化设计-2.8至2.13 §〇 开关 / M3c-11 补口）。
  // 全部默认关：关闭态对应端点按规划返回 404，既有剧情树与章节链路不变。
  // PLOT_FORESHADOW：伏笔台账五端点；PLOT_TIMELINE：时间线只读端点；PLOT_CONSISTENCY：一致性四端点 + 忽略统计。
  PLOT_FORESHADOW: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  PLOT_TIMELINE: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  PLOT_CONSISTENCY: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // W1–W4 遗留缺口 #1/#3（契约口径方案 v1.0 §二–§四）。
  // PLOT_CONSISTENCY_CHARACTER_RULES：角色称呼四条规则参与 check；默认关。
  //   关闭态缺省执行集合仍为 W25a 六条；请求显式传角色规则返回 400 CONSISTENCY_CHARACTER_RULES_DISABLED。
  // PLOT_CONSISTENCY_IGNORES：忽略状态持久化（GET/PUT/DELETE .../ignores）与跨 run 抑制；默认关。
  //   关闭态三端点 404、check/list 不计算 suppressed、PATCH 只累计计数（回到 v1 行为）。
  PLOT_CONSISTENCY_CHARACTER_RULES: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  PLOT_CONSISTENCY_IGNORES: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // W25b F4 §2.11 锚点后半程（剧情强化设计-2.8至2.13 §五）。
  // 默认关：关闭态失效列表/重挂/解除/批量四端点 404，既有锚点 CRUD 与惰性判定行为不变。
  PLOT_ANCHOR_LIFECYCLE: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // W25b F5 §2.12 草稿可追溯（剧情强化设计-2.8至2.13 §六）。
  // 默认关：关闭态来源两端点 404，且接受修订/保存/导入不写 chapter_draft_origins。
  PLOT_DRAFT_TRACE: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // W25b F6 §2.13 作品备份（剧情强化设计-2.8至2.13 §七）。
  // 默认关：关闭态备份四端点 404，既有树导出（schema_version=2/3，不含版本与锚点）不变。
  WORK_BACKUP: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // W22 选区菜单 P1/P2：匹配阈值可配置（口径 6，默认语义 0.6 / 人名 0.7）。
  // 阈值随选区索引响应下发，前端不再硬编码；越界直接启动失败（配置错误不静默降级）。
  SELECTION_SEMANTIC_THRESHOLD: z.coerce.number().min(0).max(1).default(0.6),
  SELECTION_NAME_THRESHOLD: z.coerce.number().min(0).max(1).default(0.7),
  // ── M-Ed-6 正文批注与知识引用灰度（设计 02 §十） ──
  // ANNOTATION_LAYER：批注聚合读取与正文引用写入的总开关。
  //   false（生产默认）：只放行白名单作者/作品，其余请求 503 `ANNOTATION_LAYER_DISABLED`；
  //     关闭只停用读取与呈现，**数据保留**（评论/角色锚点/引用一行不删），重新打开即恢复。
  //   true：全量开启；白名单随之失效（无需清理配置）。
  //   测试环境默认开启，保证既有端点测试覆盖；如需验证关闭行为，显式设 'false'。
  // ANNOTATION_LAYER_AUTHOR_WHITELIST / WORK_WHITELIST：逗号分隔 uuid，命中任一即放行；
  //   两者都为空且开关关闭 = 全量停用（回滚口径）。
  ANNOTATION_LAYER: z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? process.env.NODE_ENV === 'test'
        : value === 'true' || value === true,
    z.boolean()
  ),
  ANNOTATION_LAYER_AUTHOR_WHITELIST: z.preprocess(csvList, z.array(z.string().min(1)).default([])),
  ANNOTATION_LAYER_WORK_WHITELIST: z.preprocess(csvList, z.array(z.string().min(1)).default([])),
  N8N_ARCHIVE_WEBHOOK_URL: z.preprocess((value) => value === '' ? undefined : value, z.string().url().optional()),
  N8N_ARCHIVE_TOKEN: z.preprocess((value) => value === '' ? undefined : value, z.string().min(1).optional()),
  COLLAB_HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  COLLAB_MAX_CITATIONS: z.coerce.number().int().positive().default(8),
  COLLAB_ARCHIVE_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  // ── 协作保留期清理（07 协作与治理批次 4 · T4.2，D-7=A；入口 `pnpm --filter @storyforge/api cleanup:collab`） ──
  // 三个保留天数：0 = 关闭该类清理（不删，审计仍记录本次未清理）；负数 / 小数启动失败。默认 365 / 90 / 30。
  // 空字符串回落默认（与 AI_TASK_QUEUE_CONCURRENCY 同写法）：避免 `KEY=` 被 coerce 成 0 而静默关闭清理。
  COLLAB_AUDIT_RETENTION_DAYS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(0).default(365)
  ),
  COLLAB_NOTIFICATION_RETENTION_DAYS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(0).default(90)
  ),
  COLLAB_NOTIFICATION_READ_RETENTION_DAYS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(0).default(30)
  ),
  // 每章保留的最近版本快照数（手动与回滚快照、当前版本、进行中修订集的快照永不清理，不占此配额）。
  COLLAB_VERSION_SNAPSHOT_KEEP: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(0).default(50)
  ),
  // 分批删除的批大小与单次运行上限（与 AI_RETENTION_* 同口径）；单次上限 0 = 本次不删。
  COLLAB_RETENTION_BATCH_SIZE: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(1).default(5000)
  ),
  COLLAB_RETENTION_PER_RUN_LIMIT: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().min(0).default(100_000)
  ),
  // ── 模型配置中心 P1b（cURL 模板凭据加密） ──
  // 只从 env 读取，Base64 编码的 32 字节密钥；缺失时 cURL 导入/调用 fail-closed
  // （普通模型目录/绑定与其他 Provider 不受影响），生产须由部署者显式注入。
  // 密文格式 `mcurl:<key_version>:<iv>:<tag>:<ciphertext>`；AAD 绑定 author_id + model_catalog_id。
  // MODEL_CONFIG_ENC_OLD_KEYS 为轮换窗口内旧密钥，格式 `<版本>:<base64>`，逗号分隔。
  MODEL_CONFIG_ENC_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().optional()
  ),
  MODEL_CONFIG_ENC_KEY_VERSION: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().regex(/^[0-9]{1,3}$/).default('1')
  ),
  MODEL_CONFIG_ENC_OLD_KEYS: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().optional()
  ),
  // ── 运行态开关治理（技术方案 v1.0 §六，2026-12-20 拍板） ──
  // RUNTIME_FLAGS_ENABLED：能力开关是否走「运行态覆盖」。
  //   false（默认）：isEnabled 直接返回 env 值，**不查库、不建快照**，行为与改造前逐字节一致；
  //   true：读 runtime_flags 覆盖（进程内 5s 快照 + 显式 reload），env 仍是兜底默认值。
  RUNTIME_FLAGS_ENABLED: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // 进程内快照 TTL（毫秒）：过期后下一次读取自动重建；reload 会立即失效。
  RUNTIME_FLAGS_TTL_MS: z.coerce.number().int().min(100).max(600_000).default(5000),
  // 敏感开关的最大授权时窗（小时）：写入时 expires_at 必须落在 now + 该值之内（默认 24h）。
  RUNTIME_FLAGS_SENSITIVE_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  // 运行态开关的 owner 名单（逗号分隔作者 uuid）：仓库当前没有角色表，写权限用白名单表达；
  // 留空 = 任何人都不能写（默认安全）。读端点不受此名单限制。
  RUNTIME_FLAGS_OWNER_IDS: z.preprocess(csvList, z.array(z.string().uuid()).default([])),
  // ── AI 与 Agent 平台能力键（06 域批次 2 · D-4=A） ──
  // 测试环境默认开（覆盖新端点用例），生产默认关：关闭态入口 404，前端零请求、无外部平台调用。
  // AI_GENERATION：AI 创作任务发起/重试（POST ai-tasks / retry）；
  // COLLAB_AGENT：协同任务创建；AI_WORKFLOW_RUN：工作流运行；ARKCLAW：ArkClaw 问答。
  // 均不进敏感名单（见 runtime-flags.ts RUNTIME_FLAG_BINDINGS 注释），灰度归属见 07 放量计划。
  AI_GENERATION: z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? process.env.NODE_ENV === 'test'
        : value === 'true' || value === true,
    z.boolean()
  ),
  COLLAB_AGENT: z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? process.env.NODE_ENV === 'test'
        : value === 'true' || value === true,
    z.boolean()
  ),
  AI_WORKFLOW_RUN: z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? process.env.NODE_ENV === 'test'
        : value === 'true' || value === true,
    z.boolean()
  ),
  ARKCLAW: z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? process.env.NODE_ENV === 'test'
        : value === 'true' || value === true,
    z.boolean()
  ),
  // AGENT_TASK_WINDOW：Agent 任务浮窗（P4-1），默认关闭（所有环境）；与前端 agent.taskWindow dual 绑定。
  // 关闭态：新会话写接口 404 + AGENT_TASK_WINDOW_DISABLED，旧记录只读保留；开启态：入口走浮窗。
  AGENT_TASK_WINDOW: z
    .enum(['true', 'false'])
    .optional()
    .default('false')
    .transform((value) => value === 'true'),
  // MODEL_CONFIG_CENTER：模型配置中心 P2 的统一模型绑定入口（模型页/作品/Agent/工作流/知识库库务）。
  // 默认关（生产）：关闭时界面不出「默认与覆盖」入口，保持既有解析路径；测试环境默认开便于 e2e 覆盖。
  MODEL_CONFIG_CENTER: z.preprocess(
    (value) =>
      value === undefined || value === ''
        ? process.env.NODE_ENV === 'test'
        : value === 'true' || value === true,
    z.boolean()
  )
});

// M6 T04 启动必填校验：生产环境不允许落回本地默认值（数据库/Redis 连接串必须显式注入）。
// 缺失即启动失败（非零退出），避免「半启动」连到错误库；开发/测试保持默认值不变。
const envWithReleaseChecks = envSchema.superRefine((value, ctx) => {
  if (value.NODE_ENV !== 'production') return;
  for (const key of ['DATABASE_URL', 'REDIS_URL'] as const) {
    if (!process.env[key] || process.env[key]!.trim() === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `${key} 在 NODE_ENV=production 时必须显式配置（不允许使用本地默认值）`
      });
    }
  }
  // 账号与安全批次 1（T1.1 / D-4=A）：体验令牌密钥与连接串同口径——生产缺失即启动失败，
  // 避免静默使用可预测密钥签发体验访问令牌。
  if (!process.env.EXPERIENCE_TOKEN_SECRET || process.env.EXPERIENCE_TOKEN_SECRET.trim() === '') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['EXPERIENCE_TOKEN_SECRET'],
      message: 'EXPERIENCE_TOKEN_SECRET 在 NODE_ENV=production 时必须显式配置（≥32 位，无源码默认值）'
    });
  }
  // 06 域 T1.2（D-2=B）：凭据加密密钥与体验令牌同口径——生产缺失即启动失败，
  // 避免库内凭据退回明文或用可预测密钥加密。
  if (!process.env.CREDENTIAL_ENCRYPTION_KEY || process.env.CREDENTIAL_ENCRYPTION_KEY.trim() === '') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['CREDENTIAL_ENCRYPTION_KEY'],
      message: 'CREDENTIAL_ENCRYPTION_KEY 在 NODE_ENV=production 时必须显式配置（≥32 位，无源码默认值）'
    });
  }
});

export const env = envWithReleaseChecks.parse(process.env);
