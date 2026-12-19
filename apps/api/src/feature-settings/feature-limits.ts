// W28 P1 后端批次：角色列表 / 角色头像 / 协同引用 / 智能体版本保留 / 知识库上传
// 五组高级参数的解析与钳制（#5 #12 #13 #14 #16 #20）。
// 口径来源：功能常量与设置面板技术方案 v0.2 §6.1（默认 + 覆盖、按范围钳制）、
// §6.3 第 2–5 条（知识库上传、角色列表/头像、协同引用、智能体版本保留）。
//
// 与 ai/selection-prompt-budget.ts 同风格：本模块只做「配置解析」，不读 DB。
// 消费方用 FeatureSettingsService.getEffectiveValue(authorId, key) 取到作者生效值后传入；
// 缺值 / 脏值 / 越界一律回落注册表默认，保证默认行为不变。
import { getFeatureSettingDefinition, type FeatureSettingValue } from '@storyforge/contracts';

const BYTES_PER_MB = 1024 * 1024;

/** 已接线的角色列表键（默认条数 / 单次上限） */
export const CHARACTER_LIST_LIMIT_KEYS = [
  'character.list_default_limit',
  'character.list_max_limit'
] as const;
export type CharacterListLimitKey = (typeof CHARACTER_LIST_LIMIT_KEYS)[number];

/** 已接线的体积类键（注册表单位 MB，消费方用字节） */
export const CHARACTER_AVATAR_MAX_MB_KEY = 'character.avatar_max_mb' as const;
export const KNOWLEDGE_UPLOAD_MAX_MB_KEY = 'knowledge.upload_max_mb' as const;

export type NumericSettingKey =
  | CharacterListLimitKey
  | typeof CHARACTER_AVATAR_MAX_MB_KEY
  | typeof KNOWLEDGE_UPLOAD_MAX_MB_KEY
  | 'plot.collab_max_citations'
  | 'ai.agent_version_max';

function registryNumber(key: NumericSettingKey, field: 'default' | 'max'): number {
  const definition = getFeatureSettingDefinition(key);
  const value = definition?.[field];
  return typeof value === 'number' ? value : 0;
}

/**
 * 解析单项：非数字 / 非有限数 / 缺失 → 注册表默认；数字按注册表 min–max 钳制并取整。
 * 脏值不抛错（面板可容忍历史脏数据），与 buildFeatureSettingsSnapshot 的口径一致。
 */
function resolveInt(key: NumericSettingKey, raw: FeatureSettingValue | undefined): number {
  const definition = getFeatureSettingDefinition(key);
  const fallback = typeof definition?.default === 'number' ? definition.default : 0;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  let value = Math.floor(raw);
  if (definition?.min !== undefined) value = Math.max(definition.min, value);
  if (definition?.max !== undefined) value = Math.min(definition.max, value);
  return value;
}

function mbToBytes(mb: number): number {
  return Math.round(mb * BYTES_PER_MB);
}

// ───────────────────────────── 角色列表 ─────────────────────────────

/** 角色列表额度（逐作者生效值） */
export interface CharacterListLimits {
  /** 未指定 limit 时的默认返回条数 */
  defaultLimit: number;
  /** 单次最多返回条数（limit 的受理上限） */
  maxLimit: number;
}

/** 注册表默认值（200 / 500），与 P0 常量一致 */
export const DEFAULT_CHARACTER_LIST_LIMITS: CharacterListLimits = {
  defaultLimit: registryNumber('character.list_default_limit', 'default'),
  maxLimit: registryNumber('character.list_max_limit', 'default')
};

/**
 * 作者生效值（可缺省）→ 角色列表额度。
 * 成对约束：默认条数不得超过单次上限（否则按上限收敛，不报错），避免「默认值取不到数据」。
 */
export function resolveCharacterListLimits(
  values: Partial<Record<CharacterListLimitKey, FeatureSettingValue>> = {}
): CharacterListLimits {
  const maxLimit = resolveInt('character.list_max_limit', values['character.list_max_limit']);
  const requestedDefault = resolveInt(
    'character.list_default_limit',
    values['character.list_default_limit']
  );
  return { defaultLimit: Math.min(requestedDefault, maxLimit), maxLimit };
}

// ───────────────────────────── 角色头像 ─────────────────────────────

/** 头像体积上限（字节），默认 1MB */
export const DEFAULT_AVATAR_MAX_BYTES = mbToBytes(registryNumber(CHARACTER_AVATAR_MAX_MB_KEY, 'default'));

/** 作者生效值（MB，可缺省）→ 头像体积上限（字节） */
export function resolveAvatarMaxBytes(
  values: Partial<Record<typeof CHARACTER_AVATAR_MAX_MB_KEY, FeatureSettingValue>> = {}
): number {
  return mbToBytes(resolveInt(CHARACTER_AVATAR_MAX_MB_KEY, values[CHARACTER_AVATAR_MAX_MB_KEY]));
}

// ───────────────────────────── 协同引用 ─────────────────────────────

/** 协同结果引用条数上限，默认 8（原 COLLAB_MAX_CITATIONS 环境变量口径） */
export const DEFAULT_COLLAB_MAX_CITATIONS = registryNumber('plot.collab_max_citations', 'default');

/** 作者生效值（可缺省）→ 协同检索引用条数上限 */
export function resolveCollabMaxCitations(
  values: Partial<Record<'plot.collab_max_citations', FeatureSettingValue>> = {}
): number {
  return resolveInt('plot.collab_max_citations', values['plot.collab_max_citations']);
}

// ───────────────────────────── 智能体版本保留 ─────────────────────────────

/** 每个智能体保留的历史版本数，默认 50 */
export const DEFAULT_AGENT_VERSION_MAX = registryNumber('ai.agent_version_max', 'default');

/** 作者生效值（可缺省）→ 智能体版本保留数 */
export function resolveAgentVersionMax(
  values: Partial<Record<'ai.agent_version_max', FeatureSettingValue>> = {}
): number {
  return resolveInt('ai.agent_version_max', values['ai.agent_version_max']);
}

// ───────────────────────────── 知识库上传 ─────────────────────────────

/** 单个知识文件上传上限（字节），默认 20MB */
export const DEFAULT_KNOWLEDGE_UPLOAD_MAX_BYTES = mbToBytes(
  registryNumber(KNOWLEDGE_UPLOAD_MAX_MB_KEY, 'default')
);

/** 作者生效值（MB，可缺省）→ 知识库单文件上传上限（字节） */
export function resolveKnowledgeUploadMaxBytes(
  values: Partial<Record<typeof KNOWLEDGE_UPLOAD_MAX_MB_KEY, FeatureSettingValue>> = {}
): number {
  return mbToBytes(resolveInt(KNOWLEDGE_UPLOAD_MAX_MB_KEY, values[KNOWLEDGE_UPLOAD_MAX_MB_KEY]));
}
