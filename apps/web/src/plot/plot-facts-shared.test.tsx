import { describe, expect, it } from 'vitest';
import {
  FACT_EVENT_TYPE_LABEL,
  FACT_ISSUE_LABEL,
  FACT_STATUS_LABEL,
  KNOWLEDGE_STATE_LABEL,
  eventRequiresCharacter,
  eventTypeLabel
} from './plot-facts-shared';

// M3c-6 T08 信息差展示常量（设计 §4.2 / §6.2 / §7）
describe('plot-facts-shared', () => {
  it('covers all five event types with Chinese labels', () => {
    expect(Object.keys(FACT_EVENT_TYPE_LABEL)).toEqual([
      'reader_learn',
      'character_learn',
      'character_forget',
      'character_false_belief',
      'character_use'
    ]);
    expect(FACT_EVENT_TYPE_LABEL.reader_learn).toBe('读者获知');
    expect(FACT_EVENT_TYPE_LABEL.character_false_belief).toBe('角色误信');
  });

  it('labels knowledge states, fact statuses and checkup codes', () => {
    expect(KNOWLEDGE_STATE_LABEL).toEqual({ unaware: '不知道', knows: '知道', false_belief: '误信' });
    expect(FACT_STATUS_LABEL).toEqual({ active: '启用', archived: '已归档' });
    expect(FACT_ISSUE_LABEL['F-01']).toBe('角色使用未知事实');
    expect(Object.keys(FACT_ISSUE_LABEL)).toHaveLength(5);
  });

  it('requires a character for every event except reader_learn', () => {
    expect(eventRequiresCharacter('reader_learn')).toBe(false);
    expect(eventRequiresCharacter('character_learn')).toBe(true);
    expect(eventRequiresCharacter('character_use')).toBe(true);
  });

  it('falls back to the raw type when an unknown enum arrives', () => {
    expect(eventTypeLabel('reader_learn')).toBe('读者获知');
    expect(eventTypeLabel('character_dream')).toBe('character_dream');
  });
});
