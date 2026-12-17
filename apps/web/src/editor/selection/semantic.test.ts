import { describe, expect, it } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { parseDocument, schema } from '@storyforge/editor-schema';
import type { SelectionCharacterEntry, SelectionKnowledgeEntry } from '@storyforge/contracts';
import { countSelectionBlocks } from './semantic';
import {
  classifySelection,
  dialogueConfidence,
  descriptionConfidence
} from './semantic';

const character = (name: string, aliases: string[] = [], identity: string | null = null): SelectionCharacterEntry => ({
  id: crypto.randomUUID(),
  name,
  identity,
  aliases,
  last_appearance: null
});

const knowledge = (title: string, tags: string[] = [], entryType = 'setting'): SelectionKnowledgeEntry => ({
  id: crypto.randomUUID(),
  title,
  entry_type: entryType,
  tags,
  library_scope: 'work'
});

describe('W22 选区语义分类器（纯函数）', () => {
  it('对话：引号 + 言说动词达到默认阈值 0.6', () => {
    const text = '「你终于来了。」他低声说，指尖在桌面上敲了两下。';
    expect(dialogueConfidence(text)).toBeGreaterThanOrEqual(0.6);
    const result = classifySelection({ text, blockCount: 1 });
    expect(result.type).toBe('dialogue');
    expect(result.passed_threshold).toBe(true);
  });

  it('描写段：感官词密度高时达到阈值', () => {
    const text = '风从窗缝里钻进来，带着雨后的湿冷与泥土的香气，走廊尽头的灯光昏黄，映得墙面一片黯淡。';
    expect(descriptionConfidence(text)).toBeGreaterThanOrEqual(0.6);
    const result = classifySelection({ text, blockCount: 1 });
    expect(result.type).toBe('description');
    expect(result.passed_threshold).toBe(true);
  });

  it('人名：精确名 > 别名 > 前缀，命中后类型为 name 并带候选 id', () => {
    const hero = character('林晚', ['晚晚'], '主角');
    const exact = classifySelection({ text: '林晚', blockCount: 1, characters: [hero] });
    expect(exact.type).toBe('name');
    expect(exact.confidence).toBe(1);
    expect(exact.character_ids).toEqual([hero.id]);

    const alias = classifySelection({ text: '晚晚', blockCount: 1, characters: [hero] });
    expect(alias.confidence).toBeGreaterThanOrEqual(0.7);
    expect(alias.character_ids).toEqual([hero.id]);

    const prefix = classifySelection({ text: '林', blockCount: 1, characters: [hero] });
    expect(prefix.type).not.toBe('name');
  });

  it('设定词：知识条目与设定集合并索引，命中标题/标签', () => {
    const setting = knowledge('灵力体系', ['世界观']);
    const byTitle = classifySelection({ text: '灵力体系', blockCount: 1, knowledge: [setting] });
    expect(byTitle.type).toBe('setting');
    expect(byTitle.knowledge_entry_ids).toEqual([setting.id]);

    const byTag = classifySelection({ text: '世界观', blockCount: 1, knowledge: [setting] });
    expect(byTag.type).toBe('setting');
    expect(byTag.confidence).toBeGreaterThanOrEqual(0.6);

    const other = knowledge('宗门志', [], 'article');
    const merged = classifySelection({ text: '宗门志', blockCount: 1, knowledge: [setting, other] });
    expect(merged.knowledge_entry_ids).toEqual([other.id]);
  });

  it('跨段：选区覆盖 ≥3 个文本块时给出 crossBlock', () => {
    const result = classifySelection({ text: '他走了。她没有回头。雨还在下。', blockCount: 3 });
    expect(result.type).toBe('crossBlock');
    expect(result.confidence).toBe(0.8);
    expect(result.passed_threshold).toBe(true);
  });

  it('阈值可配置：抬高人名阈值后别名不再命中', () => {
    const hero = character('林晚', ['晚晚']);
    const result = classifySelection({
      text: '晚晚',
      blockCount: 1,
      characters: [hero],
      thresholds: { semantic: 0.6, name: 0.95 }
    });
    expect(result.type).not.toBe('name');
    expect(result.character_ids).toEqual([]);
  });

  it('大选区（>5000 字）跳过语义与跨段信号', () => {
    const result = classifySelection({ text: '字'.repeat(5001), blockCount: 5 });
    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('too_long');
    expect(result.confidence).toBe(0);
    expect(result.passed_threshold).toBe(false);
    expect(result.character_ids).toEqual([]);
    expect(result.knowledge_entry_ids).toEqual([]);
  });

  it('未过阈值只记录类型，不标记 passed_threshold', () => {
    const result = classifySelection({ text: '嗯', blockCount: 1 });
    expect(result.type).toBe('description');
    expect(result.passed_threshold).toBe(false);
  });

  it('块数计算：跨段判定只看顶层块索引差', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const doc = parseDocument({
      type: 'doc',
      content: ['第一段', '第二段', '第三段'].map((text) => ({
        type: 'paragraph',
        content: [{ type: 'text', text }]
      }))
    });
    const view = new EditorView(host, { state: EditorState.create({ schema, doc }) });
    const secondStart = doc.child(0).nodeSize;
    const thirdStart = secondStart + doc.child(1).nodeSize;
    expect(countSelectionBlocks(view, 1, thirdStart + 2)).toBe(3);
    expect(countSelectionBlocks(view, 1, 2)).toBe(1);
    view.destroy();
  });
});
