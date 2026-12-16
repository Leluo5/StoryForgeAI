import { useEffect, useState } from 'react';
import { Button, Modal } from '@storyforge/ui';
import type { ChapterContextResponse } from '@storyforge/contracts';
import { getChapterContext } from '../works/writing-client';
import { knowledgeClient } from '../knowledge/knowledge-client';
import './chapter-navigation.css';

// W21 T07 · 章节右键「查看剧情节点 / 关联知识」。
// 无锚点时只提示可跳章节，不渲染节点（降级）；知识条目复用作品引用账本，可查看/取消。
interface Props {
  workId: string;
  chapterId: string;
  chapterTitle: string;
  onClose(): void;
  onOpenPlotNode(nodeId: string): void;
  fetchContext?: typeof getChapterContext;
}

export function ChapterContextDialog({
  workId,
  chapterId,
  chapterTitle,
  onClose,
  onOpenPlotNode,
  fetchContext = getChapterContext
}: Props) {
  const [data, setData] = useState<ChapterContextResponse | undefined>(undefined);
  const [error, setError] = useState('');
  const [busyRef, setBusyRef] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(undefined);
    setError('');
    fetchContext(workId, chapterId).then((result) => {
      if (!cancelled) setData(result);
    }).catch((cause: unknown) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : '章节联动信息加载失败');
    });
    return () => { cancelled = true; };
  }, [chapterId, fetchContext, workId]);

  async function removeRef(refId: string): Promise<void> {
    setBusyRef(refId);
    try {
      await knowledgeClient.removeRef(workId, refId);
      setData((current) => current
        ? { ...current, knowledge_refs: current.knowledge_refs.filter((ref) => ref.ref_id !== refId) }
        : current);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '取消关联失败');
    } finally {
      setBusyRef(null);
    }
  }

  return <Modal open onClose={onClose} title={`${chapterTitle} · 剧情与知识`}>
    <div className="chapter-context">
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">正在加载…</p>}
      {data && <>
        <section className="chapter-context__section" aria-label="本章剧情节点">
          <h3>剧情节点</h3>
          {data.plot_nodes.length === 0 ? (
            <p className="chapter-context__empty">本章暂无剧情锚点，右键只做章节定位。</p>
          ) : (
            <ul>
              {data.plot_nodes.map((node) => (
                <li key={`${node.node_id}-${node.paragraph_pid}`}>
                  <button type="button" onClick={() => onOpenPlotNode(node.node_id)}>{node.title || '未命名节点'}</button>
                  {node.excerpt && <span>{node.excerpt}</span>}
                  <span>{node.status === 'active' ? '锚点有效' : '锚点已失效'}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="chapter-context__section" aria-label="关联知识条目">
          <h3>关联知识条目</h3>
          {data.knowledge_refs.length === 0 ? (
            <p className="chapter-context__empty">本作品暂无引用知识条目。</p>
          ) : (
            <ul>
              {data.knowledge_refs.map((ref) => (
                <li key={ref.ref_id}>
                  <a href={`/knowledge?entry=${encodeURIComponent(ref.entry_id ?? ref.ref_id)}`} target="_blank" rel="noreferrer">{ref.title}</a>
                  <span>{ref.entry_type}{ref.ref_status === 'active' ? '' : ref.ref_status === 'source_deleted' ? ' · 来源已失效' : ' · 引用异常'}</span>
                  <Button variant="ghost" size="sm" disabled={busyRef === ref.ref_id}
                    onClick={() => void removeRef(ref.ref_id)}>取消关联</Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </>}
    </div>
  </Modal>;
}
