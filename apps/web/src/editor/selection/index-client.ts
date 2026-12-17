import {
  SELECTION_THRESHOLDS_DEFAULT,
  selectionCharacterIndexResponseSchema,
  selectionKnowledgeIndexResponseSchema,
  type SelectionCharacterIndexResponse,
  type SelectionKnowledgeEntry,
  type SelectionKnowledgeIndexResponse,
  type SelectionThresholds
} from '@storyforge/contracts';
import { apiRequest } from '../../api/client';

// W22 实体索引客户端（设计 §3.2 + 产品口径 2）
// 缓存策略：服务端为主、前端持久化兜底。
//   - 每次菜单/工作台需要索引时都先请求服务端（服务端有 30s 进程内缓存）；
//   - 请求失败时回落到 localStorage 里上次成功的结果，保证离线/后端抖动时菜单仍可给动作；
//   - 成功后按服务端响应整体覆盖本地缓存（不做本地合并，避免与服务端口径分叉）。
// 「最近出场」直接使用服务端投影（chapter_character_appearances），前端不二次计算。

export const SELECTION_INDEX_STORAGE_PREFIX = 'editor.selectionIndex.';

interface StoredCache {
  savedAt: number;
  characters?: SelectionCharacterIndexResponse;
  knowledge?: SelectionKnowledgeIndexResponse;
}

export interface SelectionIndexSnapshot {
  characters: SelectionCharacterIndexResponse['characters'];
  knowledge: SelectionKnowledgeEntry[];
  thresholds: SelectionThresholds;
  /** true 表示至少一侧用了本地兜底（服务端不可用），供 UI 提示「索引可能不是最新」 */
  stale: boolean;
  /** 服务端不可用且无缓存时的错误信息（不阻断菜单，只是没有推荐动作） */
  error?: string;
}

export interface SelectionIndexStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SelectionIndexClient {
  characters(workId: string): Promise<SelectionCharacterIndexResponse>;
  knowledge(workId: string): Promise<SelectionKnowledgeIndexResponse>;
}

function storageOrDefault(storage?: SelectionIndexStorage): SelectionIndexStorage | undefined {
  if (storage) return storage;
  return typeof localStorage !== 'undefined' ? localStorage : undefined;
}

export function selectionIndexCacheKey(workId: string): string {
  return `${SELECTION_INDEX_STORAGE_PREFIX}${workId}`;
}

/** 读取本地兜底缓存；损坏或缺失返回 null（不抛错） */
export function readCachedSelectionIndex(
  workId: string,
  storage?: SelectionIndexStorage
): StoredCache | null {
  const store = storageOrDefault(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(selectionIndexCacheKey(workId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredCache;
    if (typeof parsed?.savedAt !== 'number') return null;
    const characters = parsed.characters
      ? selectionCharacterIndexResponseSchema.safeParse(parsed.characters)
      : null;
    const knowledge = parsed.knowledge
      ? selectionKnowledgeIndexResponseSchema.safeParse(parsed.knowledge)
      : null;
    return {
      savedAt: parsed.savedAt,
      ...(characters?.success ? { characters: characters.data } : {}),
      ...(knowledge?.success ? { knowledge: knowledge.data } : {})
    };
  } catch {
    return null;
  }
}

/** 覆盖写入本地缓存（只写成功的服务端响应） */
export function writeCachedSelectionIndex(
  workId: string,
  patch: Partial<Omit<StoredCache, 'savedAt'>>,
  storage?: SelectionIndexStorage
): void {
  const store = storageOrDefault(storage);
  if (!store) return;
  const current = readCachedSelectionIndex(workId, store);
  const characters = patch.characters ?? current?.characters;
  const knowledge = patch.knowledge ?? current?.knowledge;
  const next: StoredCache = {
    savedAt: Date.now(),
    ...(characters ? { characters } : {}),
    ...(knowledge ? { knowledge } : {})
  };
  try {
    store.setItem(selectionIndexCacheKey(workId), JSON.stringify(next));
  } catch {
    // 配额/隐私模式写入失败不影响主路径（服务端为主）
  }
}

export function clearCachedSelectionIndex(workId: string, storage?: SelectionIndexStorage): void {
  const store = storageOrDefault(storage);
  if (!store) return;
  try {
    store.removeItem(selectionIndexCacheKey(workId));
  } catch {
    // 忽略：清理失败不影响功能
  }
}

export const selectionIndexClient: SelectionIndexClient = {
  characters(workId) {
    return apiRequest(
      `/api/v1/works/${encodeURIComponent(workId)}/characters/index`,
      selectionCharacterIndexResponseSchema
    );
  },
  knowledge(workId) {
    return apiRequest(
      `/api/v1/works/${encodeURIComponent(workId)}/knowledge/index`,
      selectionKnowledgeIndexResponseSchema
    );
  }
};

function emptySnapshot(error?: string): SelectionIndexSnapshot {
  return {
    characters: [],
    knowledge: [],
    thresholds: SELECTION_THRESHOLDS_DEFAULT,
    stale: true,
    ...(error ? { error } : {})
  };
}

/**
 * 读取索引：两侧并发请求，各自失败时回落到本地缓存（口径 2）。
 * 不抛错——菜单在索引缺失时退化为「无推荐动作」，不影响主组动作。
 */
export async function loadSelectionIndex(
  workId: string,
  options: { client?: SelectionIndexClient; storage?: SelectionIndexStorage } = {}
): Promise<SelectionIndexSnapshot> {
  const client = options.client ?? selectionIndexClient;
  const store = storageOrDefault(options.storage);
  const cached = readCachedSelectionIndex(workId, store);
  const [charactersResult, knowledgeResult] = await Promise.allSettled([
    client.characters(workId),
    client.knowledge(workId)
  ]);

  const characters =
    charactersResult.status === 'fulfilled' ? charactersResult.value : cached?.characters;
  const knowledge = knowledgeResult.status === 'fulfilled' ? knowledgeResult.value : cached?.knowledge;

  if (charactersResult.status === 'fulfilled' || knowledgeResult.status === 'fulfilled') {
    writeCachedSelectionIndex(
      workId,
      {
        ...(charactersResult.status === 'fulfilled' ? { characters: charactersResult.value } : {}),
        ...(knowledgeResult.status === 'fulfilled' ? { knowledge: knowledgeResult.value } : {})
      },
      store
    );
  }

  const stale = charactersResult.status === 'rejected' || knowledgeResult.status === 'rejected';
  const error =
    charactersResult.status === 'rejected' && knowledgeResult.status === 'rejected'
      ? charactersResult.reason instanceof Error
        ? charactersResult.reason.message
        : '索引加载失败'
      : undefined;

  if (!characters && !knowledge) return emptySnapshot(error);

  return {
    characters: characters?.characters ?? [],
    knowledge: knowledge?.entries ?? [],
    thresholds: knowledge?.thresholds ?? characters?.thresholds ?? SELECTION_THRESHOLDS_DEFAULT,
    stale,
    ...(error ? { error } : {})
  };
}
