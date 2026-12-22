import { createContext, useContext } from 'react';
import type {
  CharacterBoardResponse,
  CharacterRelation,
  CharacterRelationType,
  CharacterView,
  CharacterViewFilters
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { CharacterClient } from './character-client';
import type { CharacterGraphChangeEvent } from './character-realtime';
import type { CharacterTagIndex } from './character-tags';

export interface CharacterLayoutPosition {
  character_id: string;
  x: number | null;
  y: number | null;
  arranged: boolean;
  sort_index: number;
}

export interface CharacterPoint { x: number; y: number; }

export interface CharacterPositionUpdate { character_id: string; x: number; y: number; }

export interface CharacterFilters {
  keyword?: string;
  country_region?: string | null;
  faith?: string | null;
  faction?: string | null;
  race?: string | null;
  occupation?: string | null;
  age_band?: string | null;
  /** 图谱 UI 标签过滤（卷 S2 §六）：仅影响当前视图渲染，不写回视图筛选 */
  tags?: string[];
  /** any=包含任一（默认），all=包含全部 */
  tag_mode?: CharacterTagMode;
  /** 硬过滤时保留硬关系（血缘/师徒/宿敌等 P0/P1）一跳邻居，默认 true */
  protect_hard_neighbors?: boolean;
}

export type CharacterTagMode = 'any' | 'all';

/** 标签过滤所需的只读上下文（角色标签来自知识库档案，关系用于硬邻居保护） */
export interface CharacterTagFilterContext {
  tagsByCharacter: Record<string, string[]>;
  relations: Array<Pick<CharacterRelation, 'source_id' | 'target_id' | 'type_id'>>;
  relationTypes: Array<Pick<CharacterRelationType, 'id' | 'code'>>;
}

/** P0/P1 硬关系 code（与 apps/api/src/character/subgraph/relation-classification.ts 对齐） */
const HARD_RELATION_CODES = new Set([
  'kinship_father_child',
  'kinship_mother_child',
  'kinship_sibling',
  'kinship_sister',
  'kinship_spouse',
  'kinship_grandparent',
  'kinship_adoption',
  'kinship_step',
  'society_master_apprentice',
  'emotion_admiration',
  'emotion_lover',
  'emotion_first_love',
  'camp_hostile',
  'camp_nemesis'
]);

function matchesTagFilter(nodeTags: readonly string[], selected: readonly string[], mode: CharacterTagMode): boolean {
  if (mode === 'all') return selected.every((tag) => nodeTags.includes(tag));
  return selected.some((tag) => nodeTags.includes(tag));
}

/**
 * 计算标签命中集合；protect_hard_neighbors 时把命中角色的 P0/P1 一跳邻居一并保留
 * （设计 §3.1 种子/硬邻居豁免的版图浏览等价实现）。
 */
function resolveTaggedCharacterIds(
  characters: CharacterBoardResponse['characters'],
  filters: CharacterFilters,
  context: CharacterTagFilterContext | undefined
): Set<string> | null {
  const selected = filters.tags ?? [];
  if (selected.length === 0) return null;
  const mode = filters.tag_mode ?? 'any';
  const tagsByCharacter = context?.tagsByCharacter ?? {};
  const visible = new Set<string>();
  for (const character of characters) {
    if (matchesTagFilter(tagsByCharacter[character.id] ?? [], selected, mode)) visible.add(character.id);
  }
  if (filters.protect_hard_neighbors === false || !context) return visible;

  const hardTypeIds = new Set(
    context.relationTypes.filter((type) => HARD_RELATION_CODES.has(type.code)).map((type) => type.id)
  );
  for (const relation of context.relations) {
    if (!hardTypeIds.has(relation.type_id)) continue;
    if (visible.has(relation.source_id)) visible.add(relation.target_id);
    if (visible.has(relation.target_id)) visible.add(relation.source_id);
  }
  return visible;
}

export interface CharacterBoardData {
  view: CharacterBoardResponse['view'];
  characters: CharacterBoardResponse['characters'];
  relations: CharacterRelation[];
  relation_types: CharacterRelationType[];
  layout: CharacterLayoutPosition[];
}

const ERROR_LABEL: Record<string, string> = {
  CHARACTER_VERSION_CONFLICT: '角色资料已被更新，请刷新后重试',
  // 批次 2 T2.2：视图接口的业务码（后端 ConflictException 写在 details.code）
  VIEW_VERSION_CONFLICT: '视图筛选已被其他窗口更新，已按最新版本重试',
  VIEW_DEFAULT_UNDELETABLE: '默认视图不可删除',
  CHARACTER_DEFAULT_VIEW_LOCKED: '默认视图不可删除',
  CHARACTER_RELATION_SELF: '关系两端不能是同一角色',
  CHARACTER_RELATION_EXISTS: '该关系已存在',
  CHARACTER_RELATION_TYPE_IN_USE: '该关系类型已被使用，无法删除',
  // 批次 3 T3.5：关系类型停用与删除的后端业务码（409 写在 details.code）
  RELATION_TYPE_DISABLED: '该关系类型已停用，不能用于新建关系；可在「关系类型」中恢复',
  RELATION_TYPE_BUILTIN: '内置关系类型不可删除，可改为停用',
  RELATION_TYPE_HAS_INSTANCES: '该关系类型已被关系引用，无法删除',
  CHARACTER_RELATION_TYPE_DIRECTION_LOCKED: '关系类型方向已锁定，无法修改',
  CHARACTER_ALREADY_ARCHIVED: '角色已是归档状态',
  CHARACTER_NOT_ARCHIVED: '角色未归档，无法恢复',
  CHARACTER_MERGE_SELF: '不能合并到自己',
  CHARACTER_ARCHIVE_SCAN_RUNNING: '该角色已有扫描在进行中，请稍后',
  CHARACTER_AI_DRAFT_PENDING: '该角色已有进行中的 AI 草稿',
  CHARACTER_VIEW_NAME_EXISTS: '视图名称已存在',
  CHARACTER_IMPORT_INVALID: '导入文件校验未通过',
  AI_TOOL_DISABLED: 'AI 工具已停用，请在 Agent 管理中开启'
};

/** 业务错误码：后端把业务码写在 `error.details.code`（`error.code` 只有 HTTP 级枚举） */
export function apiErrorCode(cause: ApiError): string {
  const details = cause.details as { code?: unknown } | null | undefined;
  return typeof details?.code === 'string' ? details.code : cause.code;
}

export function characterErrorMessage(cause: unknown): string {
  if (cause instanceof ApiError) {
    const code = apiErrorCode(cause);
    if (cause.status === 409) return ERROR_LABEL[code] ?? `${cause.message}（版本冲突）`;
    return ERROR_LABEL[code] ?? cause.message ?? '角色操作失败';
  }
  if (cause instanceof Error && cause.message) return cause.message;
  return '角色操作失败';
}

/** 409 冲突（视图筛选版本冲突据此触发「刷新版本后重试一次」） */
export function isApiConflict(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 409;
}

/** 实时更新状态（卷 S3 前端落地）：offline/error 时 UI 提示，恢复后自动补齐 */
export type CharacterRealtimeStatus = 'idle' | 'syncing' | 'live' | 'offline' | 'error';

/** 推送通道：SSE 为主，轮询为降级兜底 */
export type CharacterRealtimeTransport = 'idle' | 'sse' | 'polling';

export interface CharacterRealtimeState {
  status: CharacterRealtimeStatus;
  /** 当前推送通道（idle=SSE 建连中；polling=SSE 不可用或连续失败） */
  transport: CharacterRealtimeTransport;
  /** 最近一次成功同步时间（毫秒时间戳）；null 表示尚未成功同步 */
  lastSyncedAt: number | null;
  /** 当前版图签名短版本号；重复事件据此短路 */
  version: string | null;
}

/** 新建视图入参（复用客户端契约 schema 的输入类型，前端不自造字段） */
export type CharacterViewCreateInput = Parameters<CharacterClient['createView']>[1];

export interface CharacterStore {
  workId: string;
  /** 版图客户端：工具栏导入导出与归档复用同一份注入实现（T41） */
  client: CharacterClient;
  viewId: string | null;
  board: CharacterBoardData | null;
  views: CharacterView[];
  loading: boolean;
  busy: boolean;
  error: string;
  notice: string;
  /** 后台增量同步状态（轮询 / 在线恢复 / 可见性恢复） */
  realtime: CharacterRealtimeState;
  /** 最近一次增量更新产生的领域事件（审计与后续 WS 通道复用） */
  graphEvents: CharacterGraphChangeEvent[];
  filters: CharacterFilters;
  /** 角色 → 知识库标签索引（标签过滤控件候选项） */
  tagIndex: CharacterTagIndex;
  /** 标签过滤上下文（关系与类型用于硬邻居保护） */
  tagContext: CharacterTagFilterContext | undefined;
  selectedCharacterId: string | null;
  selectedRelationId: string | null;
  lastLayoutSnapshot: CharacterPositionUpdate[] | null;
  setError(message: string): void;
  setNotice(message: string): void;
  setFilters(filters: CharacterFilters): void;
  selectCharacter(characterId: string | null): void;
  selectRelation(relationId: string | null): void;
  setViewId(viewId: string | null): void;
  reload(): Promise<void>;
  /** 断线恢复 / AI 建图完成后按当前视图增量补齐；返回是否发生了变更 */
  refreshBoard(): Promise<boolean>;
  filterBoardCharacters(): CharacterBoardResponse['characters'];
  /** 拖拽结束批量提交坐标；成功后合并到本地 layout，失败展示错误并返回 false */
  saveLayout(updates: CharacterPositionUpdate[]): Promise<boolean>;
  /** 切换视图（批次 2 T2.2）：切换前强制 flush 待保存的筛选（D-2） */
  switchView(viewId: string): Promise<void>;
  /** 新建视图并切过去；失败返回 null（错误已写入 store.error） */
  createView(input: CharacterViewCreateInput): Promise<CharacterView | null>;
  renameView(viewId: string, name: string): Promise<boolean>;
  /** 删除视图；默认视图在界面上禁用，服务端兜底返回 409 */
  deleteView(viewId: string): Promise<boolean>;
  /** 把角色加入当前视图；返回服务端新增数，失败 -1 */
  addViewMembers(characterIds: string[]): Promise<number>;
  /** 把角色移出当前视图 */
  removeViewMember(characterId: string): Promise<boolean>;
  /** 立即落盘待保存的视图筛选（切换视图 / 成员操作 / 卸载前调用） */
  flushViewFilters(): Promise<void>;
}

export const CharacterStoreContext = createContext<CharacterStore | null>(null);

export function useCharacterStore(): CharacterStore {
  const store = useContext(CharacterStoreContext);
  if (!store) throw new Error('useCharacterStore 必须在 CharacterStoreProvider 内使用');
  return store;
}

export function filterCharacters(
  characters: CharacterBoardResponse['characters'],
  filters: CharacterFilters,
  tagContext?: CharacterTagFilterContext
): CharacterBoardResponse['characters'] {
  const keyword = (filters.keyword ?? '').trim().toLowerCase();
  const taggedIds = resolveTaggedCharacterIds(characters, filters, tagContext);
  return characters.filter((character) => {
    if (taggedIds && !taggedIds.has(character.id)) return false;
    if (keyword) {
      const haystack = [character.name, character.six_dim.country_region, character.six_dim.faith, character.six_dim.faction, character.six_dim.race, character.six_dim.occupation, character.six_dim.age_band]
        .filter((v): v is string => v != null)
        .join('\n')
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    if (filters.country_region !== undefined) {
      const v = character.six_dim.country_region;
      if (filters.country_region === null ? v !== null : v !== filters.country_region) return false;
    }
    if (filters.faith !== undefined) {
      const v = character.six_dim.faith;
      if (filters.faith === null ? v !== null : v !== filters.faith) return false;
    }
    if (filters.faction !== undefined) {
      const v = character.six_dim.faction;
      if (filters.faction === null ? v !== null : v !== filters.faction) return false;
    }
    if (filters.race !== undefined) {
      const v = character.six_dim.race;
      if (filters.race === null ? v !== null : v !== filters.race) return false;
    }
    if (filters.occupation !== undefined) {
      const v = character.six_dim.occupation;
      if (filters.occupation === null ? v !== null : v !== filters.occupation) return false;
    }
    if (filters.age_band !== undefined) {
      const v = character.six_dim.age_band;
      if (filters.age_band === null ? v !== null : v !== filters.age_band) return false;
    }
    return true;
  });
}

export function toViewFilters(filters: CharacterFilters): CharacterViewFilters {
  const result: CharacterViewFilters = {};
  if (filters.keyword) result.keyword = filters.keyword;
  if (filters.country_region !== undefined) result.country_region = filters.country_region;
  if (filters.faith !== undefined) result.faith = filters.faith;
  if (filters.faction !== undefined) result.faction = filters.faction;
  if (filters.race !== undefined) result.race = filters.race;
  if (filters.occupation !== undefined) result.occupation = filters.occupation;
  if (filters.age_band !== undefined) result.age_band = filters.age_band;
  return normalizeViewFilters(result);
}

/** 批次 2 T2.3：视图筛选自动保存的防抖窗口（D-2 拍板 600 ms） */
export const VIEW_FILTER_DEBOUNCE_MS = 600;

const VIEW_FILTER_DIMENSION_KEYS = [
  'country_region',
  'faith',
  'faction',
  'race',
  'occupation',
  'age_band'
] as const;

const VIEW_FILTER_KEYS = ['keyword', ...VIEW_FILTER_DIMENSION_KEYS] as const;

/** 归一化：空关键词视为「未筛选」，避免无意义保存与反复抖动 */
export function normalizeViewFilters(filters: CharacterViewFilters): CharacterViewFilters {
  const result: CharacterViewFilters = {};
  const keyword = filters.keyword?.trim();
  if (keyword) result.keyword = keyword;
  for (const key of VIEW_FILTER_DIMENSION_KEYS) {
    const value = filters[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * 视图筛选是否等价：归一化后逐键比较。
 * 显式 null（筛选「未填写」）与 undefined（不筛选）语义不同，不能等同。
 */
export function viewFiltersEqual(a: CharacterViewFilters, b: CharacterViewFilters): boolean {
  const left = normalizeViewFilters(a);
  const right = normalizeViewFilters(b);
  return VIEW_FILTER_KEYS.every((key) => left[key] === right[key]);
}

/**
 * `board.view.filters` → 本地筛选（T2.3 回填）。
 * 标签过滤属于「仅当前渲染」的临时状态，不在 view.filters 里，按 base 原样保留。
 */
export function fromViewFilters(filters: CharacterViewFilters, base: CharacterFilters = {}): CharacterFilters {
  const next: CharacterFilters = { keyword: filters.keyword ?? '' };
  for (const key of VIEW_FILTER_DIMENSION_KEYS) {
    const value = filters[key];
    if (value !== undefined) next[key] = value;
  }
  if (base.tags) next.tags = base.tags;
  if (base.tag_mode) next.tag_mode = base.tag_mode;
  if (base.protect_hard_neighbors !== undefined) next.protect_hard_neighbors = base.protect_hard_neighbors;
  return next;
}

/** 去掉标签过滤后的筛选：跨作品角色库没有标签索引，成员候选只按关键词与六维筛选 */
export function withoutTagFilters(filters: CharacterFilters): CharacterFilters {
  const next: CharacterFilters = {};
  if (filters.keyword) next.keyword = filters.keyword;
  for (const key of VIEW_FILTER_DIMENSION_KEYS) {
    const value = filters[key];
    if (value !== undefined) next[key] = value;
  }
  return next;
}

export function toBoardData(response: CharacterBoardResponse): CharacterBoardData {
  return {
    view: response.view,
    characters: response.characters,
    relations: response.relations as CharacterRelation[],
    relation_types: response.relation_types as CharacterRelationType[],
    layout: response.layout as CharacterLayoutPosition[]
  };
}

export function findLayoutEntry(layout: CharacterLayoutPosition[], characterId: string): CharacterLayoutPosition | null {
  return layout.find((entry) => entry.character_id === characterId) ?? null;
}

export function hasArranged(layout: CharacterLayoutPosition[]): boolean {
  return layout.some((entry) => entry.arranged);
}
