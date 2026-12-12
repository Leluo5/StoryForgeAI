import { describe, expect, it } from 'vitest';
import {
  createDuetTaskSchema,
  duetGroupSchema,
  duetMergeSchema,
  duetStatusSchema
} from './character-duet';

const uuid = () => crypto.randomUUID();

describe('character duet contracts', () => {
  it('requires exactly two character ids and rejects a third', () => {
    expect(createDuetTaskSchema.safeParse({ work_id: uuid(), chapter_id: uuid(), character_ids: [uuid(), uuid()] }).success).toBe(true);
    expect(createDuetTaskSchema.safeParse({ work_id: uuid(), chapter_id: uuid(), character_ids: [uuid(), uuid(), uuid()] }).success).toBe(false);
    expect(createDuetTaskSchema.safeParse({ work_id: uuid(), chapter_id: uuid(), character_ids: [uuid()] }).success).toBe(false);
    expect(createDuetTaskSchema.safeParse({ work_id: uuid(), chapter_id: uuid(), character_ids: ['not-a-uuid', uuid()] }).success).toBe(false);
  });

  it('defines the four duet statuses', () => {
    expect(duetStatusSchema.options).toEqual(['running', 'partial', 'merged', 'failed']);
    expect(duetStatusSchema.safeParse('partial').success).toBe(true);
    expect(duetStatusSchema.safeParse('pending').success).toBe(false);
  });

  it('validates the duet group snapshot', () => {
    const base = {
      id: uuid(),
      work_id: uuid(),
      chapter_id: uuid(),
      character_ids: [uuid(), uuid()],
      status: 'running',
      graph_version: 'v1',
      created_at: new Date().toISOString()
    };
    expect(duetGroupSchema.safeParse(base).success).toBe(true);
    expect(duetGroupSchema.safeParse({ ...base, character_ids: [uuid()] }).success).toBe(false);
    expect(duetGroupSchema.safeParse({ ...base, status: 'cancelled' }).success).toBe(false);
  });

  it('requires author confirmation before merge', () => {
    expect(duetMergeSchema.safeParse({ confirmed: true }).success).toBe(true);
    expect(duetMergeSchema.safeParse({ confirmed: false }).success).toBe(false);
  });

  it('allows the author to pick result characters when resolving a merge conflict', () => {
    expect(duetMergeSchema.safeParse({ confirmed: true, selected_character_ids: [uuid()] }).success).toBe(true);
    expect(duetMergeSchema.safeParse({ confirmed: true, selected_character_ids: [uuid(), uuid()] }).success).toBe(true);
    expect(duetMergeSchema.safeParse({ confirmed: true, selected_character_ids: [] }).success).toBe(false);
    expect(duetMergeSchema.safeParse({ confirmed: true, selected_character_ids: [uuid(), uuid(), uuid()] }).success).toBe(false);
  });
});
