import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FEATURE_FLAGS,
  parseFlag,
  readAllFeatureFlags,
  readFeatureFlag,
  type FlagStorage,
} from './feature-flags';

function storage(entries: Record<string, string>): FlagStorage {
  return {
    getItem: (key: string): string | null => (key in entries ? entries[key] ?? null : null),
  };
}

describe('parseFlag', () => {
  it('treats on-values as true and off-values as false', () => {
    for (const raw of ['1', 'true', 'yes', 'on', ' TRUE ', 'On']) {
      expect(parseFlag(raw, false)).toBe(true);
    }
    for (const raw of ['0', 'false', 'no', 'off', 'FALSE', 'Off']) {
      expect(parseFlag(raw, true)).toBe(false);
    }
  });

  it('falls back to the default for missing or garbage values', () => {
    expect(parseFlag(null, false)).toBe(false);
    expect(parseFlag('', false)).toBe(false);
    expect(parseFlag('garbage', true)).toBe(true);
  });
});

describe('readFeatureFlag', () => {
  it('reads an explicit on value over the default', () => {
    expect(readFeatureFlag('editor.aiMenu', storage({ 'editor.aiMenu': '1' }))).toBe(true);
    expect(readFeatureFlag('editor.contextMenu', storage({ 'editor.contextMenu': 'false' }))).toBe(false);
  });

  it('uses defaults when the storage has no entry', () => {
    expect(readFeatureFlag('editor.contextMenu', storage({}))).toBe(true);
    expect(readFeatureFlag('editor.aiMenu', storage({}))).toBe(false);
    expect(readFeatureFlag('editor.selectionBar', storage({}))).toBe(false);
    expect(readFeatureFlag('editor.perfDecorations', storage({}))).toBe(true);
    expect(readFeatureFlag('editor.linkage', storage({}))).toBe(true);
  });

  it('uses defaults when no storage is available', () => {
    expect(readFeatureFlag('editor.aiMenu', undefined)).toBe(DEFAULT_FEATURE_FLAGS['editor.aiMenu']);
  });
});

describe('readAllFeatureFlags', () => {
  it('reads every flag in a single snapshot', () => {
    const all = readAllFeatureFlags(storage({
      'editor.contextMenu': '1',
      'editor.aiMenu': 'true',
      'editor.selectionBar': '0',
      'editor.perfDecorations': '0',
      'editor.linkage': '0',
    }));
    expect(all).toEqual({
      'editor.contextMenu': true,
      'editor.aiMenu': true,
      'editor.selectionBar': false,
      'editor.perfDecorations': false,
      'editor.linkage': false,
    });
  });
});
