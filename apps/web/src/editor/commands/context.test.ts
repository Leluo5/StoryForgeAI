import { describe, expect, it } from 'vitest';
import { buildCommandContext, AI_PARAM_COMMANDS } from './context';
import type { ParamStorage } from './params';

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

const baseInput = {
  snapshot: { from: 2, to: 12, text: '被选中的文字', baseVersion: 3 },
  readonly: false,
  saveState: 'saved' as const,
  aiTaskRunning: false,
  capabilities: { knowledge: true, recommend: false, roleMarks: true, aiMenu: false },
};

describe('buildCommandContext', () => {
  it('passes through snapshot / readonly / saveState / aiTaskRunning / capabilities (§4.1)', () => {
    const ctx = buildCommandContext(baseInput);
    expect(ctx.snapshot).toEqual(baseInput.snapshot);
    expect(ctx.readonly).toBe(false);
    expect(ctx.saveState).toBe('saved');
    expect(ctx.aiTaskRunning).toBe(false);
    expect(ctx.capabilities).toEqual(baseInput.capabilities);
  });

  it('loads remembered params for AI commands from storage (D25 结果前置)', () => {
    const store = storage({ 'editor.cmdParams.ai.polish': '{"tone":"webnovel"}' });
    const ctx = buildCommandContext(baseInput, store);
    expect(ctx.params['ai.polish']).toEqual({ tone: 'webnovel' });
  });

  it('ignores invalid stored JSON (D25 参数非法忽略记忆)', () => {
    const store = storage({ 'editor.cmdParams.ai.expand': 'garbage' });
    const ctx = buildCommandContext(baseInput, store);
    expect(ctx.params['ai.expand']).toBeUndefined();
  });

  it('leaves params empty when no storage is provided', () => {
    const ctx = buildCommandContext(baseInput);
    expect(ctx.params).toEqual({});
  });

  it('only reads the AI parameter commands (D25 记忆键按命令)', () => {
    const store = storage({
      'editor.cmdParams.edit.copy': '{"tone":"webnovel"}', // 非 AI 命令不应读入
    });
    const ctx = buildCommandContext(baseInput, store);
    expect(ctx.params['edit.copy']).toBeUndefined();
  });

  it('exposes the AI param command list (D25)', () => {
    expect(AI_PARAM_COMMANDS).toEqual(['ai.polish', 'ai.expand', 'ai.condense', 'ai.rewrite', 'ai.continue']);
  });
});
