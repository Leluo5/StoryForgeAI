import { beforeEach, describe, expect, it } from 'vitest';
import {
  addCharacterIgnore,
  ignoreCountByRule,
  isIgnored,
  readCharacterIgnores,
  removeCharacterIgnore,
  resetCharacterIgnoresForTest
} from './character-consistency-ignore';
import { characterIgnoreKey, type CharacterFinding } from './character-consistency';

function findingOf(overrides: Partial<CharacterFinding> = {}): CharacterFinding {
  return {
    id: 'character_alias_mixed:c1:p1:0',
    rule_code: 'character_alias_mixed',
    severity: 'P2',
    chapter_id: 'chapter-1',
    paragraph_pid: 'p1',
    offset: 0,
    length: 2,
    match: '墨哥',
    before: '',
    after: '',
    prefix_ellipsis: false,
    suffix_ellipsis: false,
    message: '称呼混用',
    suggestion: '统一为规范名',
    character_id: 'c1',
    source: 'local',
    ...overrides
  };
}

beforeEach(() => resetCharacterIgnoresForTest('work-1'));

describe('character consistency ignore store (local)', () => {
  it('requires a reason and then counts the ignore by rule', () => {
    const finding = findingOf();
    expect(addCharacterIgnore('work-1', finding, '   ')).toBeNull();
    const record = addCharacterIgnore('work-1', finding, '作者确认是刻意称呼');
    expect(record?.reason).toBe('作者确认是刻意称呼');
    const records = readCharacterIgnores('work-1');
    expect(isIgnored(records, finding)).toBe(true);
    expect(ignoreCountByRule(records)).toEqual({ character_alias_mixed: 1 });
  });

  it('keys by rule + chapter + pid + match so offset shifts do not invalidate the ignore', () => {
    addCharacterIgnore('work-1', findingOf({ id: 'old-id-offset-0', offset: 0 }), '作者确认');
    const shifted = findingOf({ id: 'new-id-offset-9', offset: 9 });
    expect(isIgnored(readCharacterIgnores('work-1'), shifted)).toBe(true);
    expect(characterIgnoreKey(shifted)).toBe('character_alias_mixed|chapter-1|p1|墨哥');
  });

  it('does not connect ignores for different words in the same paragraph', () => {
    addCharacterIgnore('work-1', findingOf(), '作者确认');
    const other = findingOf({ id: 'other', offset: 6, length: 2, match: '张叁' });
    expect(isIgnored(readCharacterIgnores('work-1'), other)).toBe(false);
  });

  it('falls back to a word-level key when the paragraph pid is missing', () => {
    const noPid = findingOf({ id: 'no-pid', paragraph_pid: null, match: '张叁' });
    expect(characterIgnoreKey(noPid)).toBe('character_alias_mixed|chapter-1|张叁');
    addCharacterIgnore('work-1', noPid, '作者确认');
    expect(isIgnored(readCharacterIgnores('work-1'), { ...noPid, offset: 12 })).toBe(true);
  });

  it('still matches legacy records keyed by the offset-based finding id', () => {
    localStorage.setItem('editor.consistency.characterIgnore.work-1', JSON.stringify([
      { fingerprint: 'character_alias_mixed:c1:p1:0', rule_code: 'character_alias_mixed', reason: '历史忽略', ignored_at: '2026-01-01T00:00:00.000Z' }
    ]));
    expect(isIgnored(readCharacterIgnores('work-1'), findingOf())).toBe(true);
  });

  it('replaces an existing ignore instead of duplicating the finding', () => {
    addCharacterIgnore('work-1', findingOf(), '第一次');
    addCharacterIgnore('work-1', findingOf(), '第二次');
    expect(readCharacterIgnores('work-1')).toHaveLength(1);
    expect(readCharacterIgnores('work-1')[0]?.reason).toBe('第二次');
  });

  it('removes an ignore by stable key', () => {
    addCharacterIgnore('work-1', findingOf(), '作者确认');
    removeCharacterIgnore('work-1', findingOf({ id: 'another-id', offset: 20 }));
    expect(readCharacterIgnores('work-1')).toHaveLength(0);
    expect(isIgnored(readCharacterIgnores('work-1'), findingOf())).toBe(false);
  });
});
