import { useEffect, useState } from 'react';
import type { KnowledgeEntryOutline } from '@storyforge/contracts';
import { knowledgeClient } from '../knowledge/knowledge-client';
import './chapter-navigation.css';

// W21 T03 · 左栏「大纲」页签首版：只读展示作品小说条目的 novel.structured.outline，
// 不新建大纲编辑器（章节导航强化设计 §3.1 评审记录）。
interface Props {
  workId: string;
}

type Client = Pick<typeof knowledgeClient, 'listEntries' | 'fetchEntry'>;

export function OutlinePanel({ workId, client = knowledgeClient }: Props & { client?: Client }) {
  const [outline, setOutline] = useState<KnowledgeEntryOutline | null>(null);
  const [title, setTitle] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setOutline(null);
    client.listEntries({ scope: 'work', work_id: workId, types: ['novel'], limit: 5 })
      .then((result) => {
        const entry = result.items[0];
        if (!entry) return undefined;
        return client.fetchEntry(entry.id, { workId }).then((detail) => {
          if (cancelled) return;
          setTitle(detail.title);
          setOutline(detail.outline);
        });
      })
      .catch(() => {
        if (!cancelled) setOutline(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [client, workId]);

  if (loading) return <p className="outline-panel__state" role="status">正在加载大纲</p>;
  if (!outline) {
    return <div className="outline-panel__state">
      <p>暂无大纲</p>
      <p>在知识库完善小说条目的结构化大纲后，这里会只读展示。</p>
    </div>;
  }

  const empty = outline.chapters.length === 0
    && outline.plot_nodes.length === 0
    && outline.character_relations.length === 0
    && outline.story_lines.length === 0;
  if (empty) {
    return <div className="outline-panel__state">
      <p>「{title || '小说条目'}」暂无结构化大纲</p>
      <p>大纲只读展示，不在此处编辑。</p>
    </div>;
  }

  return <div className="outline-panel" data-outline-panel>
    {title && <h3 className="outline-panel__title">{title}</h3>}
    {outline.chapters.length > 0 && <section className="outline-panel__section">
      <h4>章节</h4>
      <ol>
        {outline.chapters.map((chapter, index) => (
          <li key={`${chapter.title}-${index}`}>
            <strong>{chapter.title}</strong>
            {chapter.summary && <span>{chapter.summary}</span>}
          </li>
        ))}
      </ol>
    </section>}
    {outline.plot_nodes.length > 0 && <section className="outline-panel__section">
      <h4>情节节点</h4>
      <ul>
        {outline.plot_nodes.map((node, index) => (
          <li key={`${node.title}-${index}`}>
            <strong>{node.title}</strong>
            <span>第 {node.chapter_index + 1} 章{node.summary ? ` · ${node.summary}` : ''}</span>
          </li>
        ))}
      </ul>
    </section>}
    {outline.character_relations.length > 0 && <section className="outline-panel__section">
      <h4>人物关系</h4>
      <ul>
        {outline.character_relations.map((relation, index) => (
          <li key={`${relation.source}-${relation.target}-${index}`}>
            <strong>{relation.source} → {relation.target}</strong>
            {relation.relation && <span>{relation.relation}</span>}
          </li>
        ))}
      </ul>
    </section>}
    {outline.story_lines.length > 0 && <section className="outline-panel__section">
      <h4>故事线</h4>
      <ul>
        {outline.story_lines.map((line, index) => (
          <li key={`${line.name}-${index}`}>
            <strong>{line.name}</strong>
            {line.description && <span>{line.description}</span>}
            {line.chapter_indexes.length > 0 && (
              <span>涉及章节：{line.chapter_indexes.map((chapter) => chapter + 1).join('、')}</span>
            )}
          </li>
        ))}
      </ul>
    </section>}
  </div>;
}
