import { describe, expect, it } from 'vitest';
import {
  bindCitationSentinels,
  restoreUnresolvedMarkers,
  scanCitationMarkers
} from './knowledge-citation-blocks';

const paragraph = (pid: string, text: string) => ({
  type: 'paragraph',
  attrs: { pid },
  content: [{ type: 'text', text }]
});

const doc = (...content: unknown[]) => ({ type: 'doc', content });

describe('A-5 知识引用块标记解析（纯函数）', () => {
  it('扫描标记：按出现顺序编号、标题去空白，并替换为定位哨兵', () => {
    const scanned = scanCitationMarkers('他推门而入。[[kb: 林远人物设定 ]]\n\n[[kb:世界观]]');
    expect(scanned.markers.map((marker) => marker.title)).toEqual(['林远人物设定', '世界观']);
    expect(scanned.markers.map((marker) => marker.index)).toEqual([0, 1]);
    expect(scanned.markdown).not.toContain('[[kb:');
    expect(scanned.markdown).toContain(scanned.markers[0]!.sentinel);
  });

  it('空标题与普通方括号文本不算引用块', () => {
    expect(scanCitationMarkers('[[kb:   ]]').markers).toHaveLength(0);
    expect(scanCitationMarkers('[参考] 正文').markers).toHaveLength(0);
    expect(scanCitationMarkers('[[kb:标题]]').markers).toHaveLength(1);
  });

  it('未命中的标记还原为原文，命中的保留哨兵', () => {
    const scanned = scanCitationMarkers('第一段[[kb:甲]]，第二段[[kb:乙]]');
    const restored = restoreUnresolvedMarkers(scanned.markdown, scanned.markers, new Set([1]));
    expect(restored).toContain('[[kb:乙]]');
    expect(restored).toContain(scanned.markers[0]!.sentinel);
    expect(restored).not.toContain('[[kb:甲]]');
  });

  it('抹掉哨兵并按所在段落记录 pid', () => {
    const scanned = scanCitationMarkers('第一段[[kb:甲]]\n\n第二段[[kb:乙]]');
    const bound = bindCitationSentinels(
      doc(paragraph('pid-1', `第一段${scanned.markers[0]!.sentinel}`), paragraph('pid-2', `第二段${scanned.markers[1]!.sentinel}`)),
      scanned.markers
    );
    expect(bound.pids.get(0)).toBe('pid-1');
    expect(bound.pids.get(1)).toBe('pid-2');
    const first = (bound.document.content as Array<{ content: Array<{ text: string }> }>)[0]!;
    expect(first.content[0]!.text).toBe('第一段');
  });

  it('哨兵落在段落之外时还原原文而不是丢字', () => {
    const scanned = scanCitationMarkers('[[kb:甲]]');
    const bound = bindCitationSentinels(
      { type: 'doc', content: [{ type: 'text', text: scanned.markers[0]!.sentinel }] },
      scanned.markers
    );
    expect(bound.pids.size).toBe(0);
    expect((bound.document.content as Array<{ text: string }>)[0]!.text).toBe('[[kb:甲]]');
  });
});
