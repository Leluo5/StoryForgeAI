import { describe, expect, it } from 'vitest';
import {
  MAX_CLASSIFY_CHARS,
  SELECTION_CONFIDENCE_THRESHOLD,
  classifySelection,
  classifySelectionText,
  computeSelectionSignals,
  countBlocks,
  quoteDensity,
} from './selection-classifier';

// ───────────── M3c-14 T01：五类识别、阈值、大选区跳过与性能预算（SEL-01/SEL-03） ─────────────

describe('countBlocks / quoteDensity', () => {
  it('counts non-empty lines as blocks (快照以 \\n 分隔块)', () => {
    expect(countBlocks('')).toBe(0);
    expect(countBlocks('单段')).toBe(1);
    expect(countBlocks('第一段\n\n第二段')).toBe(2);
    expect(countBlocks('一\n二\n三')).toBe(3);
  });

  it('computes quote density from quote characters only', () => {
    expect(quoteDensity('')).toBe(0);
    expect(quoteDensity('没有引号的一段描写')).toBe(0);
    expect(quoteDensity('“好”')).toBeCloseTo(2 / 3, 5);
    expect(quoteDensity('「走吧」')).toBeCloseTo(2 / 4, 5);
  });
});

describe('classifySelectionText（SEL-01 五类）', () => {
  it('识别对话：引号密度高且含对话动词', () => {
    const result = classifySelectionText({ text: '“你来了。”他说，“坐吧。”' });
    expect(result.kind).toBe('dialogue');
    expect(result.confidence).toBeGreaterThanOrEqual(SELECTION_CONFIDENCE_THRESHOLD);
  });

  it('识别描写段：感官词密集且无对话引号', () => {
    const result = classifySelectionText({ text: '夜色沉沉，风从窗缝钻进来，带着湿冷的气息和淡淡的血腥味。' });
    expect(result.kind).toBe('description');
    expect(result.confidence).toBeGreaterThanOrEqual(SELECTION_CONFIDENCE_THRESHOLD);
  });

  it('识别人名：角色命中且置信度 ≥0.6', () => {
    const result = classifySelectionText({
      text: '沈砚',
      entityHits: [{ kind: 'character', id: 'char-1', confidence: 0.95 }],
    });
    expect(result.kind).toBe('character-name');
    expect(result.confidence).toBe(0.95);
  });

  it('识别设定词：设定命中且置信度 ≥0.6', () => {
    const result = classifySelectionText({
      text: '玄天剑宗',
      entityHits: [{ kind: 'setting', id: 'entry-1', confidence: 0.75 }],
    });
    expect(result.kind).toBe('setting-term');
    expect(result.confidence).toBe(0.75);
  });

  it('识别跨段：跨 ≥3 个文本块，置信度随块数递增且不超过 0.9', () => {
    const three = classifySelectionText({ text: '一\n二\n三' });
    expect(three).toEqual({ kind: 'cross-block', confidence: 0.6 });
    const five = classifySelectionText({ text: '一\n二\n三\n四\n五' });
    expect(five.kind).toBe('cross-block');
    expect(five.confidence).toBeCloseTo(0.8, 5);
    expect(classifySelectionText({ text: Array.from({ length: 20 }, (_, i) => `段${i}`).join('\n') }).confidence).toBe(0.9);
  });
});

describe('classifySelectionText（阈值与边界）', () => {
  it('判不出类型时返回 null（不插推荐）', () => {
    expect(classifySelectionText({ text: '他走了。' })).toEqual({ kind: null, confidence: 0 });
    expect(classifySelectionText({ text: '' })).toEqual({ kind: null, confidence: 0 });
  });

  it('实体置信度 <0.6 不产生人名/设定分类', () => {
    const result = classifySelectionText({
      text: '沈砚',
      entityHits: [{ kind: 'character', id: 'char-1', confidence: 0.55 }],
    });
    expect(result.kind).toBeNull();
  });

  it('有引号但无对话动词时不算对话', () => {
    const signals = computeSelectionSignals({ text: '「静」' });
    expect(signals.quoteDensity).toBeGreaterThanOrEqual(0.12);
    expect(signals.speechVerbHits).toBe(0);
    expect(classifySelection(signals).kind).toBeNull();
  });

  it('>5,000 字直接跳过分类（SEL-03），菜单仍可用', () => {
    const huge = '风冷光暗'.repeat(MAX_CLASSIFY_CHARS / 4 + 10);
    expect(huge.length).toBeGreaterThan(MAX_CLASSIFY_CHARS);
    expect(classifySelectionText({ text: huge })).toEqual({ kind: null, confidence: 0 });
  });

  it('误判样本只影响推荐，不影响分类之外的主组（返回 null 时不插）', () => {
    // 「他走了」既无对话信号也无感官密度：保持 null，主组动作由菜单树自行保留
    const signals = computeSelectionSignals({ text: '他走了。' });
    expect(signals.speechVerbHits).toBe(0);
    expect(classifySelection(signals)).toEqual({ kind: null, confidence: 0 });
  });
});

describe('性能预算（SEL-03：单次分类 ≤5ms）', () => {
  it('4,000 字选区分类型均在预算内', () => {
    const text = '“你来了。”他说。夜色沉沉，风从窗缝钻进来。'.repeat(170).slice(0, 4000);
    // 预热一次，排除首次 JIT 抖动
    classifySelectionText({ text });
    const startedAt = performance.now();
    for (let index = 0; index < 5; index += 1) classifySelectionText({ text });
    const average = (performance.now() - startedAt) / 5;
    expect(average).toBeLessThan(5);
  });
});
