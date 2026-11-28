import { describe, expect, it } from 'vitest';
import {
  classifyEntryType,
  mapRuleConfidenceToScore,
  ruleToDetectionResult,
  type ClassifyInput
} from './classify';

// F2 §5.2 类型识别（纯函数）：论文 / 小说 / 灵感 / 文章（默认）+ 设定集永不自动识别。
function input(partial: Partial<ClassifyInput> & { rawContent: string }): ClassifyInput {
  return { ...partial };
}

describe('classifyEntryType · 手动指定', () => {
  it('手动指定优先于启发式', () => {
    const r = classifyEntryType(input({ rawContent: '论文摘要关键词参考文献', manualType: 'setting' }));
    expect(r.type).toBe('setting');
  });

  it('手动指定为 article 时不触发启发式', () => {
    const r = classifyEntryType(input({ rawContent: '这是一篇研究实验论文摘要关键词', manualType: 'article' }));
    expect(r.type).toBe('article');
  });
});

describe('classifyEntryType · 论文', () => {
  it('文件名含 论文/paper/abstract → paper', () => {
    expect(classifyEntryType(input({ rawContent: '内容', fileName: '我的论文.md' })).type).toBe('paper');
    expect(classifyEntryType(input({ rawContent: '内容', fileName: 'paper-final.txt' })).type).toBe('paper');
    expect(classifyEntryType(input({ rawContent: '内容', fileName: 'abstract_v1.pdf' })).type).toBe('paper');
  });

  it('正文含 摘要/关键词/参考文献 ≥2 个 → paper', () => {
    const r = classifyEntryType(input({ rawContent: '本文包含摘要与关键词，另有参考文献列表。' }));
    expect(r.type).toBe('paper');
  });

  it('仅含 1 个论文信号 → 不判为 paper', () => {
    const r = classifyEntryType(input({ rawContent: '这里只有摘要两个字。' }));
    expect(r.type).not.toBe('paper');
  });
});

describe('classifyEntryType · 小说', () => {
  it('含「第 X 章」≥2 处 → novel', () => {
    const r = classifyEntryType(input({ rawContent: '第一章 开局\n内容A\n第二章 发展\n内容B\n第三章 高潮\n内容C' }));
    expect(r.type).toBe('novel');
  });

  it('含「Chapter X」≥2 处 → novel', () => {
    const r = classifyEntryType(input({ rawContent: 'Chapter 1 Start\nChapter 2 Middle\nChapter 3 End' }));
    expect(r.type).toBe('novel');
  });

  it('对话引号比例高且长度 >5000 字 → novel', () => {
    // 每行约 13 字符含 2 个引号，600 行 ≈ 7800 字符 > 5000，引号比例 ≈ 0.15 > 0.05
    const longDialogue = Array.from({ length: 600 }, (_, i) => `“他说这是第${i}句对话内容”`).join('\n');
    const r = classifyEntryType(input({ rawContent: longDialogue }));
    expect(r.type).toBe('novel');
  });

  it('对话引号比例高但长度 ≤5000 字 → 不判为 novel', () => {
    const shortDialogue = '“他说一句”\n“她又说一句”';
    const r = classifyEntryType(input({ rawContent: shortDialogue }));
    expect(r.type).not.toBe('novel');
  });
});

describe('classifyEntryType · 灵感', () => {
  it('长度 <800 且含 灵感/想法/突然想到 → inspiration', () => {
    const r = classifyEntryType(input({ rawContent: '突然想到一个点子：把知识库做成图数据库。' }));
    expect(r.type).toBe('inspiration');
  });

  it('仅一段短文本（无空行）→ inspiration', () => {
    const r = classifyEntryType(input({ rawContent: '就一句话的短想法。' }));
    expect(r.type).toBe('inspiration');
  });

  it('长度 <800 但无灵感标记且有多段 → 不判为 inspiration', () => {
    const r = classifyEntryType(input({ rawContent: '第一段。\n\n第二段。\n\n第三段。' }));
    expect(r.type).not.toBe('inspiration');
  });
});

describe('classifyEntryType · 默认文章与置信度', () => {
  it('无任何信号 → article + 低置信度 + 不确定性警告', () => {
    // 多段、无灵感标记、无章节、无论文标记、长度不超 5000：纯普通文章
    const r = classifyEntryType(input({ rawContent: '第一段普通内容。\n\n第二段普通内容。\n\n第三段普通内容。' }));
    expect(r.type).toBe('article');
    expect(r.confidence).toBe('low');
    expect(r.warnings).toContain('KNOWLEDGE_TYPE_UNCERTAIN');
  });

  it('命中论文 → 高置信度且无警告', () => {
    const r = classifyEntryType(input({ rawContent: '摘要与关键词，参考文献齐全。' }));
    expect(r.confidence).toBe('high');
    expect(r.warnings).not.toContain('KNOWLEDGE_TYPE_UNCERTAIN');
  });
});

describe('mapRuleConfidenceToScore · 规则置信度数值映射', () => {
  it('high → 0.9（精确）', () => {
    expect(mapRuleConfidenceToScore('high')).toBe(0.9);
  });

  it('medium → 0.6（精确）', () => {
    expect(mapRuleConfidenceToScore('medium')).toBe(0.6);
  });

  it('low → 0.3（精确）', () => {
    expect(mapRuleConfidenceToScore('low')).toBe(0.3);
  });
});

describe('ruleToDetectionResult · 规则结果转检测结果', () => {
  it('保留 reasons / warnings（默认 article 路径含 KNOWLEDGE_TYPE_UNCERTAIN）', () => {
    const rule = classifyEntryType(input({ rawContent: '第一段普通内容。\n\n第二段普通内容。\n\n第三段普通内容。' }));
    const r = ruleToDetectionResult(rule);
    expect(r.type).toBe('article');
    expect(r.confidence).toBe(0.3);
    expect(r.reasons.length).toBeGreaterThan(0);
    expect(r.warnings).toContain('KNOWLEDGE_TYPE_UNCERTAIN');
  });

  it('high 置信度规则 → 数值 0.9 且无不确定性警告', () => {
    const rule = classifyEntryType(input({ rawContent: '摘要与关键词，参考文献齐全。' }));
    const r = ruleToDetectionResult(rule);
    expect(r.type).toBe('paper');
    expect(r.confidence).toBe(0.9);
    expect(r.warnings).not.toContain('KNOWLEDGE_TYPE_UNCERTAIN');
  });
});

describe('classifyEntryType · setting 永不自动识别', () => {
  it('未传 manualType 时永不返回 setting（自动路径）', () => {
    // 遍历各信号组合，任何未带 manualType 的输入都不应判为 setting
    const cases: ClassifyInput[] = [
      { rawContent: '论文摘要关键词参考文献', fileName: '我的论文.md' },
      { rawContent: '第一章 开局\n第二章 发展\n第三章 高潮' },
      { rawContent: '突然想到一个点子。' },
      { rawContent: '就一句话的短想法。' },
      { rawContent: '第一段。\n\n第二段。\n\n第三段。' }
    ];
    for (const c of cases) {
      expect(classifyEntryType(c).type).not.toBe('setting');
    }
  });
});
