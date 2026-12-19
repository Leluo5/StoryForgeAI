import { describe, expect, it } from 'vitest';
import type { Character } from '@storyforge/contracts';
import { parseDocument } from '@storyforge/editor-schema';
import {
  CHARACTER_CONSISTENCY_RULES,
  runCharacterConsistency,
  type CharacterConsistencyRule
} from './character-consistency';

function character(input: {
  id: string;
  name: string;
  aliases?: string[];
  status?: Character['status'];
}): Character {
  return {
    id: input.id,
    work_id: 'work-1',
    name: input.name,
    aliases: input.aliases ?? [],
    identity: null,
    age: null,
    gender: null,
    personality: '',
    experience: '',
    country_region: null,
    faith: null,
    faction: null,
    race: null,
    occupation: null,
    age_band: null,
    attributes: {},
    avatar_asset_id: null,
    status: input.status ?? 'active',
    merged_into_id: null,
    archived_at: null,
    origin: 'manual',
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z'
  } as Character;
}

function docOf(texts: string[]) {
  return parseDocument({
    type: 'doc',
    content: texts.map((text, index) => ({
      type: 'paragraph',
      attrs: { pid: `${String(index + 1).padStart(8, '0')}-1111-4111-8111-111111111111` },
      content: text ? [{ type: 'text', text }] : []
    }))
  });
}

const allRules: CharacterConsistencyRule[] = CHARACTER_CONSISTENCY_RULES.map((rule) => rule.code);

describe('runCharacterConsistency', () => {
  it('reports alias mixing when name/alias switch at least twice (P2)', () => {
    const lin = character({ id: 'c1', name: '林墨', aliases: ['墨哥'] });
    const result = runCharacterConsistency(
      docOf(['林墨走进客栈。墨哥笑了。林墨回头。']),
      [lin],
      'chapter-1',
      { rules: allRules }
    );
    const finding = result.findings.find((item) => item.rule_code === 'character_alias_mixed');
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe('P2');
    expect(finding?.transition_count).toBe(2);
    expect(finding?.replace).toEqual({ query: '墨哥', replacement: '林墨' });
    expect(finding?.match).toBe('墨哥');
  });

  it('does not report a single name→alias switch', () => {
    const lin = character({ id: 'c1', name: '林墨', aliases: ['墨哥'] });
    const result = runCharacterConsistency(docOf(['林墨看着墨哥。']), [lin], 'chapter-1', { rules: allRules });
    expect(result.findings.filter((item) => item.rule_code === 'character_alias_mixed')).toHaveLength(0);
  });

  it('reports archived and merged characters once, as P1', () => {
    const archived = character({ id: 'c1', name: '苏晚', aliases: ['晚姐'], status: 'archived' });
    const merged = character({ id: 'c2', name: '老周', status: 'merged' });
    const result = runCharacterConsistency(
      docOf(['苏晚来了。晚姐走了。老周没有说话。']),
      [archived, merged],
      'chapter-1',
      { rules: allRules }
    );
    const archivedFindings = result.findings.filter((item) => item.rule_code === 'character_archived_appearance');
    expect(archivedFindings).toHaveLength(2);
    expect(archivedFindings.every((item) => item.severity === 'P1')).toBe(true);
    expect(archivedFindings.map((item) => item.match)).toEqual(['苏晚', '老周']);
  });

  it('reports an alias bound to two active characters and exposes candidates', () => {
    const first = character({ id: 'c1', name: '林墨', aliases: ['阿墨'] });
    const second = character({ id: 'c2', name: '林默', aliases: ['阿墨'] });
    const result = runCharacterConsistency(docOf(['阿墨推门而入。']), [first, second], 'chapter-1', { rules: allRules });
    const finding = result.findings.find((item) => item.rule_code === 'character_alias_ambiguous');
    expect(finding?.severity).toBe('P1');
    expect(finding?.candidates?.map((candidate) => candidate.name)).toEqual(['林墨', '林默']);
    expect(finding?.replace).toBeUndefined();
  });

  it('keeps unregistered-name detection off by default and enables it explicitly', () => {
    const lin = character({ id: 'c1', name: '林墨' });
    const doc = docOf(['林默来了。林默又走了。']);
    const defaults = runCharacterConsistency(doc, [lin], 'chapter-1');
    expect(defaults.findings.some((item) => item.rule_code === 'character_alias_unregistered')).toBe(false);
    const enabled = runCharacterConsistency(doc, [lin], 'chapter-1', { rules: allRules });
    const finding = enabled.findings.find((item) => item.rule_code === 'character_alias_unregistered');
    expect(finding?.severity).toBe('P2');
    expect(finding?.occurrence_count).toBe(2);
    expect(finding?.replace).toEqual({ query: '林默', replacement: '林墨' });
  });

  it('orders P1 before P2 and provides an excerpt with ellipsis flags', () => {
    const lin = character({ id: 'c1', name: '林墨', aliases: ['墨哥'] });
    const archived = character({ id: 'c2', name: '苏晚', status: 'archived' });
    const result = runCharacterConsistency(
      docOf(['很久以前林墨来了，墨哥也来了，林墨又来了，苏晚最后出现。']),
      [lin, archived],
      'chapter-1',
      { rules: allRules }
    );
    expect(result.findings[0]?.severity).toBe('P1');
    const mixed = result.findings.find((item) => item.rule_code === 'character_alias_mixed')!;
    expect(mixed.before.length).toBeLessThanOrEqual(12);
    expect(mixed.after.length).toBeLessThanOrEqual(12);
    expect(mixed.paragraph_pid).toBeTruthy();
  });
});
