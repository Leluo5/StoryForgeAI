import { describe, expect, it } from 'vitest';
import type { CharacterStatus } from '@storyforge/contracts';
import { collectTextBlocks, runCharacterRules, type CharacterTermSource } from './character-consistency';
import { parseDocument } from './document';

// W1–W4 缺口 #1：角色称呼四条规则的共享纯函数（web/api 同一份口径）。
// 覆盖：四条规则各自命中、未登记默认关、段落 pid / offset / length 定位、排序与摘录。

function character(input: {
  id: string;
  name: string;
  aliases?: string[];
  status?: CharacterStatus;
}): CharacterTermSource {
  return {
    id: input.id,
    name: input.name,
    aliases: input.aliases ?? [],
    status: input.status ?? 'active'
  };
}

const allRules = [
  'character_alias_mixed',
  'character_archived_appearance',
  'character_alias_ambiguous',
  'character_alias_unregistered'
] as const;

describe('runCharacterRules（共享纯函数）', () => {
  it('称呼混用：规范名与别名切换 ≥2 次才报，P2，带替换预填', () => {
    const lin = character({ id: 'c1', name: '林墨', aliases: ['墨哥'] });
    const finding = runCharacterRules([{ pid: 'p-1', text: '林墨走进客栈。墨哥笑了。林墨回头。' }], [lin], {
      rules: allRules
    }).find((item) => item.rule_code === 'character_alias_mixed');
    expect(finding).toBeDefined();
    expect(finding?.severity).toBe('P2');
    expect(finding?.transition_count).toBe(2);
    expect(finding?.replace).toEqual({ query: '墨哥', replacement: '林墨' });
    expect(finding?.match).toBe('墨哥');
  });

  it('单次名→别名切换不报', () => {
    const lin = character({ id: 'c1', name: '林墨', aliases: ['墨哥'] });
    const findings = runCharacterRules([{ pid: 'p-1', text: '林墨看着墨哥。' }], [lin], { rules: allRules });
    expect(findings.filter((item) => item.rule_code === 'character_alias_mixed')).toHaveLength(0);
  });

  it('归档 / 合并角色出场各报一次，P1', () => {
    const archived = character({ id: 'c1', name: '苏晚', aliases: ['晚姐'], status: 'archived' });
    const merged = character({ id: 'c2', name: '老周', status: 'merged' });
    const findings = runCharacterRules(
      [{ pid: 'p-1', text: '苏晚来了。晚姐走了。老周没有说话。' }],
      [archived, merged],
      { rules: allRules }
    ).filter((item) => item.rule_code === 'character_archived_appearance');
    expect(findings).toHaveLength(2);
    expect(findings.every((item) => item.severity === 'P1')).toBe(true);
    expect(findings.map((item) => item.match)).toEqual(['苏晚', '老周']);
  });

  it('同名歧义：别名绑定两个活跃角色时报 P1，暴露候选且无替换预填', () => {
    const first = character({ id: 'c1', name: '林墨', aliases: ['阿墨'] });
    const second = character({ id: 'c2', name: '林默', aliases: ['阿墨'] });
    const finding = runCharacterRules([{ pid: 'p-1', text: '阿墨推门而入。' }], [first, second], {
      rules: allRules
    }).find((item) => item.rule_code === 'character_alias_ambiguous');
    expect(finding?.severity).toBe('P1');
    expect(finding?.candidates?.map((candidate) => candidate.name)).toEqual(['林墨', '林默']);
    expect(finding?.replace).toBeUndefined();
  });

  it('疑似未登记称呼默认关，显式开启后按出现次数报 P2', () => {
    const lin = character({ id: 'c1', name: '林墨' });
    const blocks = [{ pid: 'p-1', text: '林默来了。林默又走了。' }];
    const defaults = runCharacterRules(blocks, [lin]);
    expect(defaults.some((item) => item.rule_code === 'character_alias_unregistered')).toBe(false);
    const finding = runCharacterRules(blocks, [lin], { rules: allRules })
      .find((item) => item.rule_code === 'character_alias_unregistered');
    expect(finding?.severity).toBe('P2');
    expect(finding?.occurrence_count).toBe(2);
    expect(finding?.replace).toEqual({ query: '林默', replacement: '林墨' });
  });

  it('定位字段：paragraph_pid / offset / length 为真实值，摘录带省略标记', () => {
    const lin = character({ id: 'c1', name: '林墨', aliases: ['墨哥'] });
    const archived = character({ id: 'c2', name: '苏晚', status: 'archived' });
    const findings = runCharacterRules(
      [{ pid: 'p-1', text: '很久以前林墨来了，墨哥也来了，林墨又来了，苏晚最后出现。' }],
      [lin, archived],
      { rules: allRules }
    );
    expect(findings[0]?.severity).toBe('P1');
    const mixed = findings.find((item) => item.rule_code === 'character_alias_mixed')!;
    expect(mixed.paragraph_pid).toBe('p-1');
    expect(mixed.offset).toBe(9);
    expect(mixed.length).toBe(2);
    expect(mixed.before.length).toBeLessThanOrEqual(12);
    expect(mixed.after.length).toBeLessThanOrEqual(12);
    expect(mixed.prefix_ellipsis).toBe(false);
    expect(mixed.suffix_ellipsis).toBe(true);
  });

  it('排序：P1 先于 P2，同严重度按段落顺序与偏移', () => {
    const archived = character({ id: 'c1', name: '苏晚', status: 'archived' });
    const lin = character({ id: 'c2', name: '林墨', aliases: ['墨哥'] });
    const findings = runCharacterRules(
      [
        { pid: 'p-1', text: '林墨来了。墨哥来了。林墨走了。' },
        { pid: 'p-2', text: '苏晚出现。' }
      ],
      [archived, lin],
      { rules: allRules }
    );
    expect(findings.map((item) => item.severity)).toEqual(['P1', 'P2']);
    expect(findings[0]?.paragraph_pid).toBe('p-2');
  });

  it('collectTextBlocks：只取段落/标题文本，缺 pid 记 null', () => {
    const doc = parseDocument({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '标题' }] },
        { type: 'paragraph', content: [{ type: 'text', text: '正文' }] }
      ]
    });
    const blocks = collectTextBlocks(doc);
    expect(blocks.map((block) => block.text)).toEqual(['标题', '正文']);
    expect(blocks.every((block) => block.pid === null)).toBe(true);
  });
});
