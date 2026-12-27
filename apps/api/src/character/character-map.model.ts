// M4-T8 AI 建图：模型 Provider 契约
// 建图输入 = 已入库角色列表（不抽取角色，只生成关系边）
// 输出 = 关系边列表（from/to 用角色 name 或 id 引用，relation_type 用归一类型 code/label）

/** 建图输入的角色上下文（来自 character 表已入库角色） */
export interface CharacterMapCharacterInput {
  id: string;
  name: string;
  identity?: string | null;
  age_band?: string | null;
  faction?: string | null;
}

/** LLM 输出的一条关系边 */
export interface CharacterMapRelationOutput {
  from: string; // 角色 name 或 id
  to: string; // 角色 name 或 id
  relation_type: string; // 归一类型 code 或 label
  note?: string | null;
}

/** 建图 LLM 输出 */
export interface CharacterMapOutput {
  relations: CharacterMapRelationOutput[];
}

/** 建图可用关系类型（归一类型，来自 character_relation_types 表） */
export interface CharacterMapRelationTypeInput {
  code: string;
  label: string;
  directed?: boolean;
}

/** 建图已有边摘要（同一作品已落库的无向边，用于避免模型重复输出） */
export interface CharacterMapExistingRelation {
  source_name: string;
  target_name: string;
  relation_type: string;
}

/** 已有边摘要条数上限（handler 取数与提示词截断共用同一口径） */
export const CHARACTER_MAP_EXISTING_RELATION_LIMIT = 120;

/** 单次提示词带入的角色上限（handler 判定 input_truncated 与提示词截断共用同一口径） */
export const CHARACTER_MAP_CHARACTER_LIMIT = 60;

/** 建图模型 Provider 输入：作品上下文 + 已入库角色 + 关系类型 + 已有版图摘要 */
export interface CharacterMapModelContext {
  workId: string;
  characters: CharacterMapCharacterInput[];
  /** 允许输出的关系类型（可选：未提供时提示词省略该段） */
  relationTypes?: CharacterMapRelationTypeInput[];
  /** 已有关系边摘要（可选：未提供时提示词省略该段） */
  existingRelations?: CharacterMapExistingRelation[];
  /** 模型配置中心 P3：执行层解析出的模型名；未配置中心/解析失败时缺省，回落 env 默认 */
  model?: string;
}

/** 可插拔建图模型 Provider 接口（character 域，不复用章节域 AiModelProvider 的 ProseMirror 结构） */
export interface CharacterMapModelProvider {
  /** 生成角色关系边；失败时抛 Error（由 handler 转 failed retryable） */
  generateCharacterMap(context: CharacterMapModelContext): Promise<CharacterMapOutput>;
}

/** DI 注入令牌（接口无运行时元数据，用 Symbol 注入） */
export const CHARACTER_MAP_MODEL_PROVIDER = Symbol('CHARACTER_MAP_MODEL_PROVIDER');

/** 建图模型错误：携带可重试标记与错误码（供降级判定与任务状态机） */
export class CharacterMapModelError extends Error {
  constructor(
    message: string,
    public readonly retryable = true,
    public readonly code = 'CHARACTER_MAP_MODEL_ERROR'
  ) {
    super(message);
    this.name = 'CharacterMapModelError';
  }
}

/** Mock 建图 Provider：固定输出 + 可配置延迟/失败，保证测试确定性 */
export class MockCharacterMapModelProvider implements CharacterMapModelProvider {
  constructor(
    private readonly options?: {
      latencyMs?: number;
      fail?: boolean;
      output?: CharacterMapOutput;
    }
  ) {}

  async generateCharacterMap(context: CharacterMapModelContext): Promise<CharacterMapOutput> {
    const opts = this.options;
    if (opts?.latencyMs) {
      await new Promise((r) => setTimeout(r, opts.latencyMs));
    }
    if (opts?.fail) {
      throw new CharacterMapModelError('mock 建图失败', true);
    }
    if (opts?.output) return opts.output;
    // 默认输出：空关系边（角色 < 2 时由 handler 前置判定，不调用本方法）
    return { relations: [] };
  }
}
