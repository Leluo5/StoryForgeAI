import { useCallback, useEffect, useState } from 'react';
import type { KnowledgeReferencesPreview } from '@storyforge/contracts';
import { readFeatureFlag } from '../editor/feature-flags';
import { knowledgeClient } from './knowledge-client';

/** 判断引用展示开关是否打开（M3c-5 T13，D18：关闭时行为与改造前一致） */
export function refsFeatureEnabled(): boolean {
  return readFeatureFlag('knowledge-refs');
}

/**
 * 单条目引用预检（M3c-5 T13，02 §6.4 / D16），供详情展开区使用。
 * 预检失败或开关关闭时返回 `undefined`，调用方按降级展示处理。
 */
export function useEntryReferences(entryId: string | null): {
  preview: KnowledgeReferencesPreview | undefined;
  loading: boolean;
  failed: boolean;
  reload: () => Promise<void>;
} {
  const enabled = refsFeatureEnabled();
  const [preview, setPreview] = useState<KnowledgeReferencesPreview | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    if (!entryId || !enabled) return;
    setLoading(true);
    setFailed(false);
    try {
      setPreview(await knowledgeClient.fetchReferences(entryId));
    } catch {
      setPreview(undefined);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [entryId, enabled]);

  useEffect(() => {
    if (!entryId) {
      setPreview(undefined);
      setFailed(false);
      return;
    }
    void reload();
  }, [entryId, reload]);

  return { preview: enabled ? preview : undefined, loading, failed, reload };
}

/** 删除确认弹窗的引用分组：每个待删条目一份预检结果 */
export interface DeleteReferenceGroup {
  entryId: string;
  preview: KnowledgeReferencesPreview;
}

/**
 * 批量删除确认的引用预检（D16/D17）：逐条目预检并聚合。
 * 任一条目预检失败即 `degraded=true`，调用方降级为直接删除并提示（02 §6.4）。
 */
export function useDeleteReferences(entryIds: string[]): {
  groups: DeleteReferenceGroup[];
  totalRefs: number;
  loading: boolean;
  degraded: boolean;
  reload: () => Promise<void>;
} {
  const enabled = refsFeatureEnabled();
  const [groups, setGroups] = useState<DeleteReferenceGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [degraded, setDegraded] = useState(false);
  // 以排序后的 id 序列为键，避免调用方每渲染传入新数组导致重复预检
  const idsKey = [...entryIds].sort().join('|');

  const reload = useCallback(async () => {
    if (!enabled || !idsKey) return;
    setLoading(true);
    setDegraded(false);
    try {
      const ids = idsKey.split('|');
      const results = await Promise.all(
        ids.map(async (entryId) => ({ entryId, preview: await knowledgeClient.fetchReferences(entryId) }))
      );
      setGroups(results);
    } catch {
      setGroups([]);
      setDegraded(true);
    } finally {
      setLoading(false);
    }
  }, [idsKey, enabled]);

  useEffect(() => {
    if (!idsKey) {
      setGroups([]);
      setDegraded(false);
      return;
    }
    void reload();
  }, [idsKey, reload]);

  return {
    groups: enabled ? groups : [],
    totalRefs: enabled ? groups.reduce((sum, g) => sum + g.preview.total_refs, 0) : 0,
    loading,
    degraded: enabled ? degraded : false,
    reload
  };
}
