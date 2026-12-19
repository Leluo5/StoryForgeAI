import { describe, expect, it } from 'vitest';
import {
  buildFingerprint,
  buildLocationFingerprint,
  findAnchorInvalid,
  findChapterEmpty,
  findForeshadowOverdue,
  findLinkCycle,
  findNodeWithoutAnchor,
  findRelationIntervalOverlap,
  isChapterDocumentEmpty
} from './consistency-rules';

// W25a F3 §2.10 六条规则纯函数单测（设计 §4.5：每条规则各有单测，指纹稳定）。
describe('consistency-rules', () => {
  it('指纹按规则+对象稳定，长度 64', () => {
    const a = buildFingerprint('chapter_empty', 'chapter', 'c1');
    expect(a).toBe(buildFingerprint('chapter_empty', 'chapter', 'c1'));
    expect(a).toHaveLength(64);
    expect(a).not.toBe(buildFingerprint('chapter_empty', 'chapter', 'c2'));
    expect(a).not.toBe(buildFingerprint('anchor_invalid', 'chapter', 'c1'));
  });

  it('位置/词级指纹去 offset：同段同词稳定，换段/换词/换规则都变', () => {
    const key = buildLocationFingerprint('character_alias_mixed', 'ch1', 'p1', '墨哥');
    expect(key).toHaveLength(64);
    expect(key).toBe(buildLocationFingerprint('character_alias_mixed', 'ch1', 'p1', '墨哥'));
    expect(key).not.toBe(buildLocationFingerprint('character_alias_mixed', 'ch1', 'p2', '墨哥'));
    expect(key).not.toBe(buildLocationFingerprint('character_alias_mixed', 'ch1', 'p1', '阿墨'));
    expect(key).not.toBe(buildLocationFingerprint('character_archived_appearance', 'ch1', 'p1', '墨哥'));
    expect(key).not.toBe(buildLocationFingerprint('character_alias_mixed', 'ch2', 'p1', '墨哥'));
  });

  describe('foreshadow_overdue', () => {
    const order = new Map([
      ['c1', 0],
      ['c2', 1],
      ['c3', 2],
      ['c4', 3]
    ]);

    it('计划回收章节序小于全书最大章序且未回收 → 逾期，落后章数按最大值计算', () => {
      const findings = findForeshadowOverdue(
        [
          { id: 'f1', title: '断剑', status: 'planted', expected_payoff_chapter_id: 'c2' },
          { id: 'f2', title: '旧信', status: 'reinforced', expected_payoff_chapter_id: 'c3' }
        ],
        order
      );
      expect(findings).toHaveLength(2);
      expect(findings[0]?.message).toContain('已过 2 章');
      expect(findings[0]?.chapter_id).toBe('c2');
      expect(findings[1]?.entity_id).toBe('f2');
    });

    it('已回收/已放弃、无计划章、计划章为最后一章都不算逾期', () => {
      const findings = findForeshadowOverdue(
        [
          { id: 'f1', title: 'a', status: 'paid_off', expected_payoff_chapter_id: 'c1' },
          { id: 'f2', title: 'b', status: 'abandoned', expected_payoff_chapter_id: 'c1' },
          { id: 'f3', title: 'c', status: 'planted', expected_payoff_chapter_id: null },
          { id: 'f4', title: 'd', status: 'planted', expected_payoff_chapter_id: 'c4' }
        ],
        order
      );
      expect(findings).toHaveLength(0);
    });
  });

  describe('relation_interval_overlap', () => {
    const base = {
      source_id: 'a',
      target_id: 'b',
      valid_from_chapter_id: null
    };

    it('type_id 相同即同类型；区间重叠上报', () => {
      const findings = findRelationIntervalOverlap([
        { ...base, id: 'r1', type_id: 't1', tag: '师徒', valid_from_position: 0, valid_to_position: 5 },
        { ...base, id: 'r2', type_id: 't1', tag: '恩人', valid_from_position: 3, valid_to_position: 8 }
      ]);
      expect(findings).toHaveLength(1);
      expect(findings[0]?.rule_code).toBe('relation_interval_overlap');
      expect(findings[0]?.entity_id).toBe('r2');
    });

    it('标签相同但 type_id 不同也算同类型（产品口径 6）', () => {
      const findings = findRelationIntervalOverlap([
        { ...base, id: 'r1', type_id: 't1', tag: '敌对', valid_from_position: 0, valid_to_position: 5 },
        { ...base, id: 'r2', type_id: 't2', tag: '敌对', valid_from_position: 2, valid_to_position: 9 }
      ]);
      expect(findings).toHaveLength(1);
    });

    it('类型与标签都不同、或区间不重叠时不上报', () => {
      const findings = findRelationIntervalOverlap([
        { ...base, id: 'r1', type_id: 't1', tag: '师徒', valid_from_position: 0, valid_to_position: 5 },
        { ...base, id: 'r2', type_id: 't2', tag: '敌对', valid_from_position: 2, valid_to_position: 9 },
        { ...base, id: 'r3', type_id: 't1', tag: '师徒', valid_from_position: 6, valid_to_position: 9 }
      ]);
      expect(findings).toHaveLength(0);
    });

    it('不同角色对之间不比较', () => {
      const findings = findRelationIntervalOverlap([
        { ...base, id: 'r1', type_id: 't1', tag: '师徒', valid_from_position: 0, valid_to_position: 5 },
        { ...base, id: 'r2', type_id: 't1', tag: '师徒', source_id: 'a', target_id: 'c', valid_from_position: 1, valid_to_position: 4 }
      ]);
      expect(findings).toHaveLength(0);
    });
  });

  describe('anchor_invalid / node_without_anchor', () => {
    const nodeTitle = new Map([
      ['n1', '夜访'],
      ['n2', '断剑']
    ]);

    it('只上报 invalid 锚点，含手工解除', () => {
      const findings = findAnchorInvalid(
        [
          { id: 'a1', node_id: 'n1', chapter_id: 'c1', status: 'invalid', invalid_reason: 'paragraph_missing' },
          { id: 'a2', node_id: 'n2', chapter_id: 'c1', status: 'invalid', invalid_reason: 'manual_detach' },
          { id: 'a3', node_id: 'n2', chapter_id: 'c1', status: 'active', invalid_reason: null }
        ],
        nodeTitle
      );
      expect(findings.map((item) => item.entity_id)).toEqual(['a1', 'a2']);
      expect(findings[1]?.message).toContain('已手工解除');
    });

    it('active 或段落缺失的失效锚点算有锚点；manual_detach 视为作者有意解除，不报（产品口径 7）', () => {
      const findings = findNodeWithoutAnchor(
        [
          { id: 'n1', title: '夜访' },
          { id: 'n2', title: '断剑' },
          { id: 'n3', title: '已解除' },
          { id: 'n4', title: '无锚点' }
        ],
        [
          { node_id: 'n1', status: 'active', invalid_reason: null },
          { node_id: 'n2', status: 'invalid', invalid_reason: 'paragraph_missing' },
          { node_id: 'n3', status: 'invalid', invalid_reason: 'manual_detach' }
        ]
      );
      expect(findings.map((item) => item.entity_id)).toEqual(['n4']);
    });
  });

  describe('chapter_empty', () => {
    it('只有文字才算有内容', () => {
      expect(
        isChapterDocumentEmpty({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: '雨夜' }] }]
        })
      ).toBe(false);
      expect(isChapterDocumentEmpty({ type: 'doc', content: [{ type: 'paragraph' }] })).toBe(true);
    });

    it('图片章节不算空章（产品口径 8）；装饰不计入', () => {
      expect(isChapterDocumentEmpty({ type: 'doc', content: [{ type: 'image', attrs: { src: 'a.png' } }] })).toBe(false);
      expect(
        isChapterDocumentEmpty({
          type: 'doc',
          content: [{ type: 'paragraph', attrs: { pid: 'p1' } }, { type: 'horizontal_rule' }]
        })
      ).toBe(true);
    });

    it('空章给出章节级跳转', () => {
      const findings = findChapterEmpty([{ id: 'c1', title: '第一章', document: { type: 'doc', content: [] } }]);
      expect(findings).toHaveLength(1);
      expect(findings[0]?.chapter_id).toBe('c1');
      expect(findings[0]?.jump.tab).toBe('write');
    });
  });

  describe('link_cycle', () => {
    const nodeTitle = new Map([
      ['n1', '起'],
      ['n2', '承'],
      ['n3', '转']
    ]);

    it('线性边成环上报，环按节点顺序展示', () => {
      const findings = findLinkCycle(
        [
          { tree_id: 't1', source_id: 'n1', target_id: 'n2' },
          { tree_id: 't1', source_id: 'n2', target_id: 'n3' },
          { tree_id: 't1', source_id: 'n3', target_id: 'n1' }
        ],
        nodeTitle
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.entity_id).toBe('t1');
      expect(findings[0]?.message).toContain('起');
      expect(findings[0]?.message).toContain('→');
    });

    it('DAG 不上报', () => {
      const findings = findLinkCycle(
        [
          { tree_id: 't1', source_id: 'n1', target_id: 'n2' },
          { tree_id: 't1', source_id: 'n1', target_id: 'n3' }
        ],
        nodeTitle
      );
      expect(findings).toHaveLength(0);
    });
  });
});
