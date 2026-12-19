import { beforeEach, describe, expect, it } from 'vitest';
import { addCharacterIgnore, ignoreCountByRule, isIgnored, readCharacterIgnores, resetCharacterIgnoresForTest } from './character-consistency-ignore';
import type { CharacterFinding } from './character-consistency';

const finding: CharacterFinding = {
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
  character_id: 'c1'
};

beforeEach(() => resetCharacterIgnoresForTest('work-1'));

describe('character consistency ignore store (local)', () => {
  it('requires a reason and then counts the ignore by rule', () => {
    expect(addCharacterIgnore('work-1', finding, '   ')).toBeNull();
    const record = addCharacterIgnore('work-1', finding, '作者确认是刻意称呼');
    expect(record?.reason).toBe('作者确认是刻意称呼');
    const records = readCharacterIgnores('work-1');
    expect(isIgnored(records, finding)).toBe(true);
    expect(ignoreCountByRule(records)).toEqual({ character_alias_mixed: 1 });
  });

  it('replaces an existing ignore instead of duplicating the finding', () => {
    addCharacterIgnore('work-1', finding, '第一次');
    addCharacterIgnore('work-1', finding, '第二次');
    expect(readCharacterIgnores('work-1')).toHaveLength(1);
    expect(readCharacterIgnores('work-1')[0]?.reason).toBe('第二次');
  });
});
