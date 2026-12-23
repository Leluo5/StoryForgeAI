// 推荐上下文 · 当前场景角色（D-4=B）纯函数用例
// 覆盖：只取当前章节出场角色 / 稳定顺序与去重 / 无章节或无角色时为空。

import { describe, expect, it } from 'vitest';
import type { SelectionCharacterEntry } from '@storyforge/contracts';
import { sceneCharacterIdsForChapter } from './scene-characters';

const CHAPTER_A = '44444444-4444-4444-8444-444444444444';
const CHAPTER_B = '55555555-5555-4555-8555-555555555555';

function character(id: string, chapterId: string | null, name = '角色'): SelectionCharacterEntry {
  return {
    id,
    name,
    identity: null,
    aliases: [],
    last_appearance: chapterId
      ? { chapter_id: chapterId, chapter_title: '第一章', chapter_position: 0 }
      : null
  };
}

describe('sceneCharacterIdsForChapter', () => {
  it('只取最近出场章节等于当前章节的角色', () => {
    const characters = [
      character('11111111-1111-4111-8111-111111111111', CHAPTER_A, '沈青'),
      character('22222222-2222-4222-8222-222222222222', CHAPTER_B, '陆离'),
      character('33333333-3333-4333-8333-333333333333', null, '未出场')
    ];
    expect(sceneCharacterIdsForChapter(characters, CHAPTER_A)).toEqual([
      '11111111-1111-4111-8111-111111111111'
    ]);
  });

  it('保持索引下发顺序并按 id 去重', () => {
    const first = '11111111-1111-4111-8111-111111111111';
    const second = '22222222-2222-4222-8222-222222222222';
    const characters = [
      character(second, CHAPTER_A),
      character(first, CHAPTER_A),
      character(second, CHAPTER_A)
    ];
    expect(sceneCharacterIdsForChapter(characters, CHAPTER_A)).toEqual([second, first]);
  });

  it('切换章节后只返回新章节角色', () => {
    const characters = [
      character('11111111-1111-4111-8111-111111111111', CHAPTER_A),
      character('22222222-2222-4222-8222-222222222222', CHAPTER_B)
    ];
    expect(sceneCharacterIdsForChapter(characters, CHAPTER_B)).toEqual([
      '22222222-2222-4222-8222-222222222222'
    ]);
  });

  it('无章节、无索引或无匹配角色时返回空数组（不伪造）', () => {
    const characters = [character('11111111-1111-4111-8111-111111111111', CHAPTER_B)];
    expect(sceneCharacterIdsForChapter(characters, null)).toEqual([]);
    expect(sceneCharacterIdsForChapter(characters, undefined)).toEqual([]);
    expect(sceneCharacterIdsForChapter(null, CHAPTER_A)).toEqual([]);
    expect(sceneCharacterIdsForChapter([], CHAPTER_A)).toEqual([]);
    expect(sceneCharacterIdsForChapter(characters, CHAPTER_A)).toEqual([]);
  });
});
