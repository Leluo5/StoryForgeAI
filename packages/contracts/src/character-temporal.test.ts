import { describe, expect, it } from 'vitest';
import {
  appearanceSourceSchema,
  castQuerySchema,
  relationTemporalFieldsSchema,
  relationTemporalPatchSchema
} from './character-temporal';

const uuid = () => crypto.randomUUID();

describe('character temporal contracts', () => {
  it('defines the three appearance sources and rejects unknowns', () => {
    expect(appearanceSourceSchema.options).toEqual(['manual', 'roleMark', 'anchor']);
    expect(appearanceSourceSchema.safeParse('roleMark').success).toBe(true);
    expect(appearanceSourceSchema.safeParse('ai_extract').success).toBe(false);
  });

  it('accepts open-ended temporal fields and rejects bad positions', () => {
    const base = {
      work_id: uuid(),
      source_id: uuid(),
      target_id: uuid(),
      type_id: uuid(),
      pair_key: 'a:b'
    };
    expect(relationTemporalFieldsSchema.safeParse({ ...base, valid_from_position: 3, valid_to_position: 7 }).success).toBe(true);
    expect(relationTemporalFieldsSchema.safeParse({ ...base, valid_from_position: null, valid_to_position: null }).success).toBe(true);
    expect(relationTemporalFieldsSchema.safeParse({ ...base, valid_from_position: 0 }).success).toBe(false);
    expect(relationTemporalFieldsSchema.safeParse({ ...base, valid_to_position: 3, valid_from_position: 7 }).success).toBe(false);
  });

  it('caps change reason at 100 characters and rejects empty', () => {
    const base = {
      work_id: uuid(),
      source_id: uuid(),
      target_id: uuid(),
      type_id: uuid(),
      pair_key: 'a:b'
    };
    expect(relationTemporalFieldsSchema.safeParse({ ...base, change_reason: '中'.repeat(100) }).success).toBe(true);
    expect(relationTemporalFieldsSchema.safeParse({ ...base, change_reason: '中'.repeat(101) }).success).toBe(false);
    expect(relationTemporalFieldsSchema.safeParse({ ...base, change_reason: '' }).success).toBe(false);
  });

  it('validates cast query with a single chapter filter', () => {
    expect(castQuerySchema.safeParse({}).success).toBe(true);
    expect(castQuerySchema.safeParse({ chapter_id: uuid() }).success).toBe(true);
    expect(castQuerySchema.safeParse({ chapter_id: 'not-a-uuid' }).success).toBe(false);
  });

  it('patches temporal fields only within the allowed set', () => {
    expect(relationTemporalPatchSchema.safeParse({ valid_to_position: 9 }).success).toBe(true);
    expect(relationTemporalPatchSchema.safeParse({ label: '改称谓' }).success).toBe(false);
    expect(relationTemporalPatchSchema.safeParse({ valid_to_position: -1 }).success).toBe(false);
  });
});
