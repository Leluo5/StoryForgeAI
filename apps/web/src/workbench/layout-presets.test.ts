import { describe, expect, it } from 'vitest';
import {
  BUILTIN_LAYOUT_PRESETS,
  LAYOUT_STORAGE_KEY,
  MAX_CUSTOM_PRESETS,
  defaultPanelForStage,
  listPresets,
  normalizePreset,
  presetFromCurrent,
  readLayoutState,
  removeCustomPreset,
  resolvePreset,
  upsertCustomPreset,
  writeLayoutState,
  type LayoutPreset
} from './layout-presets';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    dump: () => map
  };
}

const custom = (id: string, name = '自定义'): LayoutPreset => presetFromCurrent(id, name, {
  leftTab: 'chapters', centerTab: 'manuscript', rightPanel: 'pending',
  leftWidth: 260, rightWidth: 300, leftCollapsed: false, rightCollapsed: true
});

describe('layout presets (W19 T01/T02)', () => {
  it('ships four built-in presets in writing/revising/setting/plotting order', () => {
    expect(BUILTIN_LAYOUT_PRESETS.map((preset) => preset.id)).toEqual(['writing', 'revising', 'setting', 'plotting']);
    expect(BUILTIN_LAYOUT_PRESETS.every((preset) => preset.builtin)).toBe(true);
  });

  it('clamps widths and falls back to writing preset for invalid enums', () => {
    const preset = normalizePreset({
      id: 'x', name: '  我的预设  ', leftTab: 'bad' as never, centerTab: 'bad' as never,
      rightPanel: 'bad' as never, leftWidth: 999, rightWidth: 1, leftCollapsed: true
    });
    expect(preset.name).toBe('我的预设');
    expect(preset.leftWidth).toBe(400);
    expect(preset.rightWidth).toBe(220);
    expect(preset.leftTab).toBe('chapters');
    expect(preset.centerTab).toBe('manuscript');
    expect(preset.rightPanel).toBe('recommend');
  });

  it('persists active preset and at most two customs, falling back when deleted', () => {
    const storage = memoryStorage();
    let state = readLayoutState(storage);
    expect(state.activeId).toBe('writing');
    state = upsertCustomPreset(state, custom('c1')).state;
    expect(upsertCustomPreset(state, custom('c2')).state.customs).toHaveLength(2);
    expect(upsertCustomPreset(upsertCustomPreset(state, custom('c2')).state, custom('c3')).error).toBe('LIMIT_REACHED');

    writeLayoutState(state, storage);
    expect(readLayoutState(storage).customs).toHaveLength(1);
    expect(storage.dump().get(LAYOUT_STORAGE_KEY)).toContain('c1');

    const removed = removeCustomPreset({ ...state, activeId: 'c1' }, 'c1');
    expect(removed.activeId).toBe('writing');
    expect(listPresets(removed).some((preset) => preset.id === 'c1')).toBe(false);
  });

  it('resolves unknown ids to the writing preset and ignores corrupted storage', () => {
    expect(resolvePreset('missing', []).id).toBe('writing');
    expect(readLayoutState(memoryStorage({ [LAYOUT_STORAGE_KEY]: '{not json' }))).toEqual({ activeId: 'writing', customs: [] });
    expect(MAX_CUSTOM_PRESETS).toBe(2);
  });

  it('maps chapter stage to the default right panel', () => {
    expect(defaultPanelForStage('draft')).toBe('recommend');
    expect(defaultPanelForStage('revising')).toBe('pending');
    expect(defaultPanelForStage('pending_publish')).toBe('pending');
    expect(defaultPanelForStage('published')).toBe('recommend');
  });
});
