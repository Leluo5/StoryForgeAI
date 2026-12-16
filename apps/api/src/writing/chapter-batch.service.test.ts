import { describe, expect, it } from 'vitest';
import type { EntityManager } from 'typeorm';
import {
  collectParagraphPids,
  mergeChapterDocuments,
  queryReturningRows,
  sequentialChapterTitles
} from './chapter-batch.service';

// M3c-9 T05 纯函数测试（不连数据库）：重命名编号、合并正文拼接与 pid 收集。
// 事务与四类动作的数据库级用例见 chapter-batch.service.db.test.ts（待 CI）。

const pid = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;

function paragraph(text: string, blockPid?: string): Record<string, unknown> {
  return {
    type: 'paragraph',
    ...(blockPid ? { attrs: { pid: blockPid } } : {}),
    content: [{ type: 'text', text }]
  };
}

function doc(...blocks: Array<Record<string, unknown>>): Record<string, unknown> {
  return { type: 'doc', content: blocks };
}

describe('sequentialChapterTitles', () => {
  it('按选中顺序连续编号「第 N 章」，默认从 1 开始', () => {
    expect(sequentialChapterTitles(3)).toEqual(['第 1 章', '第 2 章', '第 3 章']);
  });

  it('支持自定义起点，预览前 5 条取前 5 项', () => {
    const titles = sequentialChapterTitles(8, 5);
    expect(titles.slice(0, 5)).toEqual(['第 5 章', '第 6 章', '第 7 章', '第 8 章', '第 9 章']);
    expect(titles.at(-1)).toBe('第 12 章');
  });
});

describe('mergeChapterDocuments', () => {
  it('按传入顺序拼接块级内容，段落与标题 pid 原样保留', () => {
    const first = doc(paragraph('第一章正文', pid(1)), paragraph('续段', pid(2)));
    const second = doc({ type: 'heading', attrs: { level: 2, pid: pid(3) }, content: [{ type: 'text', text: '小标题' }] });

    const merged = mergeChapterDocuments([first, second]);

    expect(merged.type).toBe('doc');
    expect(merged.content).toHaveLength(3);
    expect(merged.content?.map((node) => node.type)).toEqual(['paragraph', 'paragraph', 'heading']);
    expect(merged.content?.[0]?.content?.[0]?.text).toBe('第一章正文');
    expect(merged.content?.[2]?.content?.[0]?.text).toBe('小标题');
    expect(collectParagraphPids(merged)).toEqual([pid(1), pid(2), pid(3)]);
  });

  it('非法文档（不安全链接）在拼接时被拒绝', () => {
    const unsafe = doc({
      type: 'paragraph',
      content: [{ type: 'text', text: '链接', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }]
    });
    expect(() => mergeChapterDocuments([unsafe])).toThrow();
  });

  it('单章合并等价于原文内容（不丢块）', () => {
    const single = doc(paragraph('独章', pid(9)));
    expect(mergeChapterDocuments([single]).content).toHaveLength(1);
  });
});

describe('collectParagraphPids', () => {
  it('收集嵌套块级 pid，忽略无 pid 的段落', () => {
    const document = doc(
      paragraph('有 pid', pid(4)),
      paragraph('无 pid'),
      { type: 'bullet_list', content: [{ type: 'list_item', content: [paragraph('列表内', pid(5))] }] }
    );
    expect(collectParagraphPids(document)).toEqual([pid(4), pid(5)]);
  });
});

describe('queryReturningRows', () => {
  // 回归：TypeORM 0.3 对 UPDATE ... RETURNING 返回 [rows, rowCount]，
  // 若直接取 .length 会把 2 当行数（曾导致 invalidated_anchors 恒为 4）。
  it('驱动返回 [rows, rowCount] 元组时取首元素的行数组', async () => {
    const manager = {
      query: async () => [[{ id: 'anchor-1' }, { id: 'anchor-2' }], 2]
    } as unknown as EntityManager;
    const rows = await queryReturningRows<{ id: string }>(manager, 'UPDATE ... RETURNING id', []);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.id)).toEqual(['anchor-1', 'anchor-2']);
  });

  it('普通查询返回行数组时原样透传；无行返回空数组', async () => {
    const plain = { query: async () => [{ id: 'row-1' }] } as unknown as EntityManager;
    expect(await queryReturningRows<{ id: string }>(plain, 'SELECT 1', [])).toHaveLength(1);
    const empty = { query: async () => [] } as unknown as EntityManager;
    expect(await queryReturningRows(empty, 'SELECT 1', [])).toEqual([]);
  });
});
