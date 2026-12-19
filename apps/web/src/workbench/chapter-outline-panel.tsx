import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Tabs } from '@storyforge/ui';
import { parseDocument } from '@storyforge/editor-schema';
import { readFeatureFlag } from '../editor/feature-flags';
import { OutlinePanel } from './outline-panel';
import {
  getChapterEditorActions,
  getChapterEditorSnapshot,
  subscribeChapterEditor
} from './chapter-editor-bridge';
import {
  currentOutlineItemId,
  parseChapterOutline,
  type ChapterOutlineItem
} from './chapter-outline-model';
import './chapter-outline.css';

// ───────────────────────────── W1 · 5a 章内大纲面板 ─────────────────────────────
// 左栏「大纲」页签内二段切换「作品 / 本章」，不新增第四个左栏页签（产品方案 §4.2）。
// 首次打开默认「本章」，之后记忆上次选择；解析只读，跳转不产生文档事务。

export const OUTLINE_SCOPE_KEY = 'editor.outline.scope';
export type OutlineScope = 'chapter' | 'work';

function readScope(): OutlineScope {
  try {
    return localStorage.getItem(OUTLINE_SCOPE_KEY) === 'work' ? 'work' : 'chapter';
  } catch {
    return 'chapter';
  }
}

function writeScope(scope: OutlineScope): void {
  try { localStorage.setItem(OUTLINE_SCOPE_KEY, scope); } catch { /* 存储不可用时静默 */ }
}

export interface ChapterOutlineListProps {
  items: readonly ChapterOutlineItem[];
  currentId?: string | undefined;
  sceneCount: number;
  tooMany?: boolean;
  onJump(item: ChapterOutlineItem): void;
  onFocusEditor?(): void;
  /** 浮层关闭按钮（焦点模式浮层用） */
  onClose?: (() => void) | undefined;
}

export function ChapterOutlineList(props: ChapterOutlineListProps) {
  const { items, currentId, sceneCount, tooMany = false, onJump, onFocusEditor, onClose } = props;
  const listRef = useRef<HTMLUListElement>(null);

  // 当前项自动滚到可见，但不抢输入焦点（§4.4）
  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>('[data-outline-current="true"]');
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [currentId]);

  if (items.length === 0) {
    return (
      <div className="chapter-outline" data-chapter-outline>
        <div className="chapter-outline__empty">
          <p>未识别到标题或场景分隔符</p>
          <p>识别规则：</p>
          <ul>
            <li>富文本标题 H1–H3 会按层级列出；</li>
            <li>整段只有 <code>※</code>、<code>* * *</code>、<code>***</code>、<code>◇◇◇</code> 时视为场景分隔符；</li>
            <li>普通空行不会被识别为场景。</li>
          </ul>
          <p className="chapter-outline__example">示例：独占一段的 <code>※</code>，下一段写「场景 1 · 摘要」。</p>
        </div>
      </div>
    );
  }

  function moveFocus(current: HTMLElement, delta: number): void {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-outline-item]') ?? [])];
    const index = buttons.indexOf(current as HTMLButtonElement);
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, index + delta))];
    next?.focus();
  }

  return (
    <div className="chapter-outline" data-chapter-outline>
      <div className="chapter-outline__meta">
        <span>共 {sceneCount} 个场景 · {items.length} 项</span>
        {tooMany ? <span role="status" className="chapter-outline__warn">本章结构过多，建议拆分章节</span> : null}
        {onClose ? <button type="button" onClick={onClose} aria-label="关闭本章大纲">✕</button> : null}
      </div>
      <ul ref={listRef} className="chapter-outline__list" role="list" aria-label="本章大纲">
        {items.map((item) => {
          const current = item.id === currentId;
          const indent = item.kind === 'heading' ? Math.max(0, item.level - 1) : 0;
          return (
            <li key={item.id} className="chapter-outline__item" style={{ paddingLeft: indent * 12 }}>
              <button
                type="button"
                data-outline-item
                data-outline-current={current ? 'true' : 'false'}
                data-kind={item.kind}
                className={`chapter-outline__link${current ? ' is-current' : ''}${item.kind === 'heading' ? ' is-heading' : ''}`}
                aria-current={current ? 'true' : undefined}
                onClick={() => onJump(item)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') { event.preventDefault(); moveFocus(event.currentTarget, 1); }
                  else if (event.key === 'ArrowUp') { event.preventDefault(); moveFocus(event.currentTarget, -1); }
                  else if (event.key === 'Home') {
                    event.preventDefault();
                    listRef.current?.querySelector<HTMLButtonElement>('[data-outline-item]')?.focus();
                  } else if (event.key === 'End') {
                    event.preventDefault();
                    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[data-outline-item]');
                    buttons?.[buttons.length - 1]?.focus();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    onFocusEditor?.();
                  }
                }}
              >
                {item.title}
                {item.kind === 'loose' ? <span className="chapter-outline__tag">宽松</span> : null}
                {item.ending ? <span className="chapter-outline__tag">结尾</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export interface ChapterOutlinePanelProps {
  workId: string;
  chapterId: string;
  /** 递增时强制切到「本章」 */
  chapterNonce?: number | undefined;
  /** 测试注入：作品大纲数据源 */
  outlineClient?: Parameters<typeof OutlinePanel>[0]['client'];
}

export function ChapterOutlinePanel({ workId, chapterId, chapterNonce = 0, outlineClient }: ChapterOutlinePanelProps) {
  // editor.chapterOutline 关闭时完全保持旧大纲行为（仅作品大纲，无二段切换）
  const enabled = readFeatureFlag('editor.chapterOutline');
  const [scope, setScope] = useState<OutlineScope>(readScope);
  const snapshot = useSyncExternalStore(subscribeChapterEditor, getChapterEditorSnapshot);
  const actions = getChapterEditorActions();

  useEffect(() => {
    if (chapterNonce > 0) {
      setScope('chapter');
      writeScope('chapter');
    }
  }, [chapterNonce]);

  function changeScope(next: OutlineScope): void {
    setScope(next);
    writeScope(next);
  }

  const outline = useMemo(() => {
    if (!snapshot || snapshot.chapterId !== chapterId) return null;
    return parseChapterOutline(parseDocument(snapshot.document));
  }, [snapshot, chapterId]);

  const currentId = useMemo(() => {
    if (!outline || !snapshot) return undefined;
    return currentOutlineItemId(outline.items, snapshot.cursorPos);
  }, [outline, snapshot]);

  if (!enabled) {
    return <OutlinePanel workId={workId} {...(outlineClient ? { client: outlineClient } : {})} />;
  }

  return (
    <div className="chapter-outline-panel" data-chapter-outline-panel>
      <Tabs
        label="大纲范围"
        items={[
          { key: 'chapter', label: '本章' },
          { key: 'work', label: '作品' }
        ]}
        activeKey={scope}
        onChange={(key) => changeScope(key as OutlineScope)}
      />
      {scope === 'work' ? (
        <OutlinePanel workId={workId} {...(outlineClient ? { client: outlineClient } : {})} />
      ) : outline ? (
        <ChapterOutlineList
          items={outline.items}
          sceneCount={outline.sceneCount}
          tooMany={outline.tooMany}
          currentId={currentId}
          onJump={(item) => actions?.jumpToBlock(item.pos)}
          onFocusEditor={() => actions?.focus()}
        />
      ) : (
        <p className="chapter-outline__state" role="status">正在读取本章正文…</p>
      )}
    </div>
  );
}

export interface FloatingChapterOutlineProps {
  chapterId: string;
  onClose(): void;
}

/** 焦点模式浮层：240px 从正文左侧滑出，Esc 关闭并归还焦点（§4.2） */
export function FloatingChapterOutline({ chapterId, onClose }: FloatingChapterOutlineProps) {
  const snapshot = useSyncExternalStore(subscribeChapterEditor, getChapterEditorSnapshot);
  const actions = getChapterEditorActions();
  const outline = useMemo(
    () => (snapshot && snapshot.chapterId === chapterId ? parseChapterOutline(parseDocument(snapshot.document)) : null),
    [snapshot, chapterId]
  );
  const currentId = useMemo(
    () => (outline && snapshot ? currentOutlineItemId(outline.items, snapshot.cursorPos) : undefined),
    [outline, snapshot]
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
      actions?.focus();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, actions]);

  return (
    <aside className="chapter-outline-float" aria-label="本章大纲浮层">
      <header className="chapter-outline-float__head">
        <strong>本章大纲</strong>
        <button type="button" onClick={() => { onClose(); actions?.focus(); }} aria-label="关闭本章大纲">✕</button>
      </header>
      {outline ? (
        <ChapterOutlineList
          items={outline.items}
          sceneCount={outline.sceneCount}
          tooMany={outline.tooMany}
          currentId={currentId}
          onJump={(item) => actions?.jumpToBlock(item.pos)}
          onFocusEditor={() => { onClose(); actions?.focus(); }}
          onClose={onClose}
        />
      ) : (
        <p className="chapter-outline__state" role="status">正在读取本章正文…</p>
      )}
    </aside>
  );
}
