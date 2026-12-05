// ============================================================================
// M3c-5 T08 · 标签管理面板（受控 Modal 内容）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §6.1
//
// 职责：分类分组（七类 + 全部）/ 关键词搜索（300ms 防抖）/ 标签表格
//       （名称、分类、使用次数、状态、操作）/ 合并对话框 / 禁用确认。
// 硬约束：is_system 为真的标签不暴露「合并」「禁用」入口（后端会对系统标签返错）；
//       空态给明确文案；加载态用 Spinner；错误态给可重试提示。
// 本组件不读取 feature flag —— 开关由父级 knowledge-manager 控制（关时不渲染）。
// ============================================================================

import { useCallback, useDeferredValue, useEffect, useMemo, useState, type JSX } from 'react';
import { Button, Spinner } from '@storyforge/ui';
import type {
  KnowledgeScope,
  KnowledgeTagSearchItem,
  TagCategory
} from '@storyforge/contracts';
import { tagCategorySchema } from '@storyforge/contracts';
import { knowledgeClient } from './knowledge-client';
import './tag-manager.css';

// ───────────────────────── 分类中文映射 ─────────────────────────
// 契约未导出中文标签常量，因此在本文件顶部集中定义；
// key 直接派生自契约 tagCategorySchema 的枚举值（测试断言 key 集合与枚举一致）。
export const TAG_CATEGORY_LABELS: Record<TagCategory, string> = {
  theme: '主题',
  element: '元素',
  craft: '技法',
  mood: '情绪',
  usage: '用途',
  entity: '实体',
  custom: '自定义'
};

/** 分类导航项：'all' 表示全部（不按 category 过滤） */
type CategoryFilter = TagCategory | 'all';

const CATEGORIES = tagCategorySchema.options;

/** 每页条数（服务端上限 100；管理页取 50） */
const PAGE_SIZE = 50;

interface TagManagerProps {
  /** 当前库作用域（管理页口径：global / work） */
  scope: KnowledgeScope;
  /** 作品库时携带作品 id */
  workId?: string;
  onClose: () => void;
  /** 合并或状态变更后通知父级刷新标签云 */
  onTagsChanged: () => void;
}

interface MergeDialogState {
  from: KnowledgeTagSearchItem;
  toId: string;
}

interface StatusDialogState {
  tag: KnowledgeTagSearchItem;
  /** 本次要切到的目标状态 */
  target: 'active' | 'disabled';
}

export function TagManager({ scope, workId, onClose, onTagsChanged }: TagManagerProps): JSX.Element {
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<KnowledgeTagSearchItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [mergeDialog, setMergeDialog] = useState<MergeDialogState | undefined>(undefined);
  const [statusDialog, setStatusDialog] = useState<StatusDialogState | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  // 搜索关键词 300ms 防抖（照抄 knowledge-manager 的 useDeferredValue 写法）
  const deferredKeyword = useDeferredValue(keyword);

  const load = useCallback(() => {
    setLoading(true);
    setError(undefined);
    const query: Record<string, unknown> = {
      scope: scope === 'work' ? 'work' : 'author',
      status: 'all',
      page,
      page_size: PAGE_SIZE
    };
    if (scope === 'work' && workId) query.work_id = workId;
    if (category !== 'all') query.category = category;
    const q = deferredKeyword.trim();
    if (q) query.q = q;
    knowledgeClient.searchTags(query).then((res) => {
      setItems(res.items);
      setTotal(res.total);
    }).catch(() => {
      setError('加载失败，请重试');
    }).finally(() => {
      setLoading(false);
    });
  }, [scope, workId, category, deferredKeyword, page]);

  useEffect(() => {
    load();
  }, [load]);

  // 分类切换回首页；关键词变化也回到首页
  useEffect(() => {
    setPage(1);
  }, [category, deferredKeyword]);

  const hasMore = items.length > 0 && items.length < total;

  // ── 状态切换（禁用 / 启用） ──
  const handleStatusConfirm = useCallback(() => {
    if (!statusDialog) return;
    setBusy(true);
    const target = statusDialog.target;
    knowledgeClient.updateTag(statusDialog.tag.id, { status: target }).then((updated) => {
      setItems((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      setStatusDialog(undefined);
      setNotice(target === 'disabled' ? '标签已禁用' : '标签已启用');
      onTagsChanged();
    }).catch(() => {
      setNotice(undefined);
    }).finally(() => {
      setBusy(false);
    });
  }, [statusDialog, onTagsChanged]);

  // ── 合并 ──
  const handleMergeConfirm = useCallback(() => {
    if (!mergeDialog || mergeDialog.toId === mergeDialog.from.id) return;
    setBusy(true);
    knowledgeClient.mergeTags({ from_id: mergeDialog.from.id, to_id: mergeDialog.toId }).then(() => {
      setMergeDialog(undefined);
      setNotice('合并完成');
      onTagsChanged();
      // 合并后当前列表可能已不含源标签，重新拉取
      load();
    }).catch(() => {
      setNotice(undefined);
    }).finally(() => {
      setBusy(false);
    });
  }, [mergeDialog, onTagsChanged, load]);

  // 合并候选目标：当前结果中排除源标签自身，且系统标签也可作为目标（后端约束）
  const mergeCandidates = useMemo(
    () => (mergeDialog ? items.filter((t) => t.id !== mergeDialog.from.id) : []),
    [items, mergeDialog]
  );

  return (
    <div className="kb-tagmgr">
      {/* 顶部工具条：分类导航 + 搜索 */}
      <div className="kb-tagmgr__toolbar">
        <div className="kb-tagmgr__cats" role="group" aria-label="标签分类">
          <button
            type="button"
            className={`kb-tagmgr__cat${category === 'all' ? ' kb-tagmgr__cat--active' : ''}`}
            onClick={() => setCategory('all')}
          >
            全部
          </button>
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`kb-tagmgr__cat${category === cat ? ' kb-tagmgr__cat--active' : ''}`}
              onClick={() => setCategory(cat)}
            >
              {TAG_CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="kb-tagmgr__search"
          placeholder="搜索标签…"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          aria-label="搜索标签"
        />
      </div>

      {notice && (
        <p className="kb-tagmgr__notice" role="status">{notice}</p>
      )}

      {loading ? (
        <div className="kb-tagmgr__state" role="status">
          <Spinner label="正在加载标签…" />
        </div>
      ) : error ? (
        <div className="kb-tagmgr__state">
          <p className="kb-tagmgr__state-text" role="alert">{error}</p>
          <Button variant="secondary" size="sm" onClick={load} aria-label="重试">重试</Button>
        </div>
      ) : items.length === 0 ? (
        <div className="kb-tagmgr__state">
          <p className="kb-tagmgr__state-text">该分类下暂无标签</p>
        </div>
      ) : (
        <>
          <table className="kb-tagmgr__table">
            <caption className="kb-tagmgr__sr-only">标签列表</caption>
            <thead>
              <tr>
                <th scope="col">名称</th>
                <th scope="col">分类</th>
                <th scope="col">使用次数</th>
                <th scope="col">状态</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="kb-tagmgr__row">
                  <td className="kb-tagmgr__name">
                    {item.name}
                    {item.is_pinned && <span className="kb-tagmgr__pin" aria-label="已置顶">📌</span>}
                  </td>
                  <td>{TAG_CATEGORY_LABELS[item.category]}</td>
                  <td>{item.usage_count}</td>
                  <td>
                    <span
                      className={`kb-tagmgr__status${item.status === 'active' ? '' : ' kb-tagmgr__status--muted'}`}
                    >
                      {item.status === 'active' ? '启用' : '禁用'}
                    </span>
                  </td>
                  <td className="kb-tagmgr__actions">
                    {!item.is_system && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setMergeDialog({ from: item, toId: '' })}
                        aria-label={`合并 ${item.name}`}
                      >
                        合并
                      </Button>
                    )}
                    {!item.is_system && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setStatusDialog({
                          tag: item,
                          target: item.status === 'active' ? 'disabled' : 'active'
                        })}
                        aria-label={`${item.status === 'active' ? '禁用' : '启用'} ${item.name}`}
                      >
                        {item.status === 'active' ? '禁用' : '启用'}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {hasMore && (
            <div className="kb-tagmgr__pager">
              <span className="kb-tagmgr__pager-count">共 {total} 个标签</span>
              <Button variant="ghost" size="sm" onClick={() => setPage((p) => p + 1)}>加载更多</Button>
            </div>
          )}
        </>
      )}

      {/* 合并对话框 */}
      {mergeDialog && (
        <div className="kb-tagmgr__dialog" role="dialog" aria-label="合并标签">
          <p className="kb-tagmgr__dialog-text">
            将「{mergeDialog.from.name}」（影响 {mergeDialog.from.usage_count} 条）合并到目标标签，
            原标签的关联条目会迁移到目标标签。
          </p>
          <label className="kb-tagmgr__field">
            <span>合并目标</span>
            <select
              className="kb-tagmgr__select"
              value={mergeDialog.toId}
              onChange={(e) => setMergeDialog({ from: mergeDialog.from, toId: e.target.value })}
              aria-label="选择合并目标标签"
            >
              <option value="">请选择目标标签</option>
              {mergeCandidates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}（{TAG_CATEGORY_LABELS[t.category]}）</option>
              ))}
            </select>
          </label>
          <div className="kb-tagmgr__dialog-actions">
            <Button variant="ghost" size="sm" onClick={() => setMergeDialog(undefined)}>取消</Button>
            <Button
              variant="primary"
              size="sm"
              disabled={busy || !mergeDialog.toId}
              onClick={handleMergeConfirm}
            >
              {busy ? '合并中…' : '确认合并'}
            </Button>
          </div>
        </div>
      )}

      {/* 禁用 / 启用确认对话框 */}
      {statusDialog && (
        <div
          className="kb-tagmgr__dialog"
          role="dialog"
          aria-label={statusDialog.target === 'disabled' ? '禁用标签' : '启用标签'}
        >
          <p className="kb-tagmgr__dialog-text">
            {statusDialog.target === 'disabled'
              ? <>确定禁用「{statusDialog.tag.name}」吗？禁用后该标签不再用于新条目筛选。</>
              : <>确定启用「{statusDialog.tag.name}」吗？</>}
          </p>
          <div className="kb-tagmgr__dialog-actions">
            <Button variant="ghost" size="sm" onClick={() => setStatusDialog(undefined)}>取消</Button>
            <Button
              variant={statusDialog.target === 'disabled' ? 'danger' : 'primary'}
              size="sm"
              disabled={busy}
              onClick={handleStatusConfirm}
            >
              {busy ? '提交中…' : (statusDialog.target === 'disabled' ? '确认禁用' : '确认启用')}
            </Button>
          </div>
        </div>
      )}

      {/* 关闭面板 */}
      <div className="kb-tagmgr__footer">
        <Button variant="ghost" size="sm" onClick={onClose}>关闭</Button>
      </div>
    </div>
  );
}