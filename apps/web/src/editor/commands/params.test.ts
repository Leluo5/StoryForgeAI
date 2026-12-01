import { describe, expect, it } from 'vitest';
import {
  applyParamChoice,
  clearCommandParams,
  formatParamLabel,
  parseParams,
  readCommandParams,
  writeCommandParams,
  type ParamStorage,
} from './params';

function storage(initial: Record<string, string> = {}): ParamStorage & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key): string | null => (key in data ? data[key] ?? null : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

describe('formatParamLabel', () => {
  it('renders a neutral label when no memory is hit (§3.13)', () => {
    expect(formatParamLabel('ai.polish', {})).toBe('润色…');
    expect(formatParamLabel('ai.expand', {})).toBe('扩写…');
    expect(formatParamLabel('ai.condense', {})).toBe('缩写…');
    expect(formatParamLabel('ai.rewrite', {})).toBe('改写…');
  });

  it('renders the tone on the label when memory is hit (§3.13 润色（更网文）)', () => {
    expect(formatParamLabel('ai.polish', { tone: 'webnovel' })).toBe('润色（更网文）');
    expect(formatParamLabel('ai.rewrite', { tone: 'literary' })).toBe('改写（更文学）');
    expect(formatParamLabel('ai.polish', { tone: 'concise' })).toBe('润色（精炼）');
  });

  it('renders the ratio on the label (§3.13 扩写（2×）)', () => {
    expect(formatParamLabel('ai.expand', { ratio: 2 })).toBe('扩写（2×）');
    expect(formatParamLabel('ai.condense', { ratio: 0.5 })).toBe('缩写（0.5×）');
  });

  it('falls back to neutral for invalid ratio (§3.13 参数非法忽略记忆)', () => {
    expect(formatParamLabel('ai.expand', { ratio: 10 })).toBe('扩写…');
    expect(formatParamLabel('ai.condense', { ratio: 0.1 })).toBe('缩写…');
  });
});

describe('parseParams', () => {
  it('parses valid JSON objects', () => {
    expect(parseParams('{"tone":"webnovel"}')).toEqual({ tone: 'webnovel' });
  });

  it('returns null for empty, garbage, or non-object JSON', () => {
    expect(parseParams(null)).toBeNull();
    expect(parseParams('')).toBeNull();
    expect(parseParams('garbage')).toBeNull();
    expect(parseParams('[]')).toBeNull();
    expect(parseParams('"string"')).toBeNull();
  });
});

describe('read/write/clearCommandParams', () => {
  it('reads, writes, and clears under the editor.cmdParams.<id> key (§3.13 记忆键)', () => {
    const store = storage();
    expect(readCommandParams('ai.polish', store)).toBeNull();
    writeCommandParams('ai.polish', { tone: 'webnovel' }, store);
    expect(store.data['editor.cmdParams.ai.polish']).toBe('{"tone":"webnovel"}');
    expect(readCommandParams('ai.polish', store)).toEqual({ tone: 'webnovel' });
    clearCommandParams('ai.polish', store);
    expect(store.data['editor.cmdParams.ai.polish']).toBeUndefined();
    expect(readCommandParams('ai.polish', store)).toBeNull();
  });
});

describe('applyParamChoice（T23 子菜单写回）', () => {
  it('选中参数立即写回；空对象表示恢复默认并删除记忆', () => {
    const store = storage();
    applyParamChoice('ai.expand', { ratio: 0.6 }, store);
    expect(readCommandParams('ai.expand', store)).toEqual({ ratio: 0.6 });
    applyParamChoice('ai.expand', {}, store);
    expect(readCommandParams('ai.expand', store)).toBeNull();
  });
});
