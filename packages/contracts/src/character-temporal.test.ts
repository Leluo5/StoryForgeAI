import { describe, expect, it } from 'vitest';
import {
  appearanceSourceSchema,
  castEntrySchema,
  castQuerySchema,
  castResponseSchema,
  recordAppearanceRequestSchema,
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

  // T07 出场表与 cast 投影
  it('defaults manual appearance source and rejects unknown keys', () => {
    expect(recordAppearanceRequestSchema.parse({ character_id: uuid() }).source).toBe('manual');
    expect(
      recordAppearanceRequestSchema.safeParse({ character_id: uuid(), source: 'anchor' }).success
    ).toBe(true);
    expect(
      recordAppearanceRequestSchema.safeParse({ character_id: uuid(), chapter_id: uuid() }).success
    ).toBe(false);
  });

  it('clamps appearance confidence to 0-1', () => {
    const id = uuid();
    expect(recordAppearanceRequestSchema.safeParse({ character_id: id, confidence: 0 }).success).toBe(true);
    expect(recordAppearanceRequestSchema.safeParse({ character_id: id, confidence: 1 }).success).toBe(true);
    expect(recordAppearanceRequestSchema.safeParse({ character_id: id, confidence: 1.5 }).success).toBe(false);
    expect(recordAppearanceRequestSchema.safeParse({ character_id: id, confidence: -0.1 }).success).toBe(false);
  });

  it('projects cast entries with traceable source and confidence', () => {
    const entry = { character_id: uuid(), name: '林砚', source: 'roleMark', confidence: 0.8 };
    expect(castEntrySchema.safeParse(entry).success).toBe(true);
    expect(castEntrySchema.safeParse({ ...entry, source: 'ai' }).success).toBe(false);
    expect(castEntrySchema.safeParse({ ...entry, confidence: 2 }).success).toBe(false);
    expect(castEntrySchema.safeParse({ ...entry, name: '' }).success).toBe(false);

    const response = { chapter_id: uuid(), entries: [entry] };
    expect(castResponseSchema.safeParse(response).success).toBe(true);
    expect(castResponseSchema.safeParse({ chapter_id: 'bad', entries: [] }).success).toBe(false);
  });
});
