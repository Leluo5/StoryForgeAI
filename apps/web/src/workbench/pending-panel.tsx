// W20 T06 · 待处理面板：把修订 / 待办 / 评论 / 版本收口成同一身份下的分组。
// 计数来自 W21 /navigation 聚合（不复用面板内部状态），分组内容直接复用旧面板组件，避免第二套数据链路。

import type { ComponentProps, JSX } from 'react';
import { RevisionPanel } from '../revision/revision-panel';
import { VersionPanel } from '../revision/version-panel';
import { CommentPanel } from '../revision/comment-panel';
import { TodoPanel } from '../revision/todo-panel';
import { AuditPanel } from '../revision/audit-panel';
import { PENDING_GROUPS, PENDING_GROUP_LABELS, type PendingGroup } from './panel-model';
import type { PendingCounts } from './pending-counts';

interface Props {
  workId: string;
  chapterId: string;
  counts?: PendingCounts | null;
  activeGroup?: PendingGroup;
  onChanged?: ComponentProps<typeof CommentPanel>['onChanged'] | undefined;
}

function groupCount(counts: PendingCounts | null | undefined, group: PendingGroup): number | null {
  if (!counts) return null;
  if (group === 'revisions') return counts.revisions;
  if (group === 'todos') return counts.todos;
  if (group === 'comments') return counts.comments;
  // 版本与审计没有「待处理」语义，不显示计数
  return null;
}

export function PendingPanel({ workId, chapterId, counts, activeGroup, onChanged }: Props): JSX.Element {
  return (
    <section role="tabpanel" aria-label="待处理" className="pending-panel">
      <p className="pending-panel__summary" role="status">
        {counts
          ? `本章待处理 ${counts.total} 条（修订 ${counts.revisions} · 待办 ${counts.todos} · 评论 ${counts.comments}）；全书 ${counts.workTotal} 条`
          : '待处理计数暂不可用，可先打开分组查看'}
      </p>
      {PENDING_GROUPS.map((group) => {
        const count = groupCount(counts, group);
        return (
          <details key={group} className="pending-panel__group" open={group === activeGroup}>
            <summary>
              {PENDING_GROUP_LABELS[group]}
              {count !== null ? <span className="pending-panel__count">{count}</span> : null}
            </summary>
            {chapterId
              ? (
                group === 'revisions' ? <RevisionPanel workId={workId} chapterId={chapterId} />
                  : group === 'versions' ? <VersionPanel workId={workId} chapterId={chapterId} />
                    : group === 'comments'
                      ? <CommentPanel workId={workId} chapterId={chapterId} {...(onChanged ? { onChanged } : {})} />
                      : group === 'todos'
                        ? <TodoPanel workId={workId} />
                        : <AuditPanel workId={workId} />
              )
              : <p className="pending-panel__empty">先选择一个章节</p>}
          </details>
        );
      })}
    </section>
  );
}
