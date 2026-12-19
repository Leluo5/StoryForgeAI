import { describe, expect, it } from 'vitest';
import type { Character } from '@storyforge/contracts';
import { parseDocument } from '@storyforge/editor-schema';
import { buildCharacterTermIndex } from './character-name-index';
import { findCharacterAtPosition } from './character-hover';

function character(id: string, name: string, aliases: string[]): Character {
  return {
    id, work_id: 'w', name, aliases, identity: null, age: null, gender: null,
    personality: '', experience: '', country_region: null, faith: null, faction: null,
    race: null, occupation: null, age_band: null, attributes: {}, avatar_asset_id: null,
    status: 'active', merged_into_id: null, archived_at: null, origin: 'manual', version: 1,
    created_at: '', updated_at: ''
  } as Character;
}

const doc = parseDocument({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: '林墨看着墨哥，苏晚走来。' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '第二段没有角色。' }] }
  ]
});
const index = buildCharacterTermIndex([
  character('c1', '林墨', ['墨哥']),
  character('c2', '苏晚', [])
]);

describe('findCharacterAtPosition (W3 6c)', () => {
  it('matches a registered name at a position inside the paragraph', () => {
    const hit = findCharacterAtPosition(doc, 2, index);
    expect(hit?.character.name).toBe('林墨');
    expect(hit?.term).toBe('林墨');
    expect(doc.textBetween(hit!.from, hit!.to)).toBe('林墨');
  });

  it('matches aliases and the longest term', () => {
    const hit = findCharacterAtPosition(doc, 6, index);
    expect(hit?.character.id).toBe('c1');
    expect(hit?.term).toBe('墨哥');
  });

  it('returns undefined for text without a character or outside textblocks', () => {
    expect(findCharacterAtPosition(doc, 15, index)).toBeUndefined();
    expect(findCharacterAtPosition(doc, 0, index)).toBeUndefined();
  });
});
