import { describe, expect, it } from 'vitest';
import {
  appendCharacterMemoryEventSchema,
  characterMemoryEventTypeSchema,
  characterMemoryQuerySchema,
  characterMemorySummarySchema,
  memoryEventSchema
} from './character-memory';

const uuid = () => crypto.randomUUID();
const now = new Date().toISOString();

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    work_id: uuid(),
    character_id: uuid(),
    chapter_id: uuid(),
    event_type: 'experience',
    summary: '第 12 章当众认下掌门之位',
    source: 'author_confirmed',
    source_ref: '第 12 章',
    occurred_at: now,
    created_at: now,
    created_by: uuid(),
    deleted_at: null,
    ...overrides
  };
}

describe('character memory contracts', () => {
  it('accepts a work-level event without chapter and unknown event types', () => {
    expect(memoryEventSchema.safeParse(event()).success).toBe(true);
    expect(memoryEventSchema.safeParse(event({ chapter_id: null, occurred_at: null })).success).toBe(true);
    expect(memoryEventSchema.safeParse(event({ event_type: 'rumor' })).success).toBe(false);
    expect(memoryEventSchema.safeParse(event({ extra: true })).success).toBe(false);
    expect(characterMemoryEventTypeSchema.options).toEqual(['experience', 'told', 'decision', 'relationship']);
  });

  it('caps the event summary at 200 characters', () => {
    expect(memoryEventSchema.safeParse(event({ summary: '中'.repeat(200) })).success).toBe(true);
    expect(memoryEventSchema.safeParse(event({ summary: '中'.repeat(201) })).success).toBe(false);
    expect(memoryEventSchema.safeParse(event({ summary: '' })).success).toBe(false);
  });

  it('rejects unknown memory sources', () => {
    expect(memoryEventSchema.safeParse(event({ source: 'import' })).success).toBe(true);
    expect(memoryEventSchema.safeParse(event({ source: 'ai_inferred' })).success).toBe(false);
  });

  it('requires an author confirmed or import append', () => {
    const base = { character_id: uuid(), event_type: 'told', summary: '被师兄告知秘境开启' };
    expect(appendCharacterMemoryEventSchema.safeParse(base).success).toBe(true);
    expect(appendCharacterMemoryEventSchema.parse(base).source).toBe('author_confirmed');
    expect(appendCharacterMemoryEventSchema.safeParse({ ...base, source: 'ai_inferred' }).success).toBe(false);
    expect(appendCharacterMemoryEventSchema.safeParse({ ...base, summary: '中'.repeat(201) }).success).toBe(false);
  });

  it('defaults retrieval to the latest 20 and caps it at 50', () => {
    expect(characterMemoryQuerySchema.parse({})).toEqual({ limit: 20 });
    expect(characterMemoryQuerySchema.parse({ limit: 50 })).toEqual({ limit: 50 });
    expect(characterMemoryQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
    expect(characterMemoryQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
  });

  it('caps retrieval keywords at two words', () => {
    expect(characterMemoryQuerySchema.parse({ q: '秘境 剑' })).toEqual({ q: '秘境 剑', limit: 20 });
    expect(characterMemoryQuerySchema.safeParse({ q: '秘境 剑 旧伤' }).success).toBe(false);
    expect(characterMemoryQuerySchema.safeParse({ event_type: 'rumor' }).success).toBe(false);
    expect(characterMemoryQuerySchema.safeParse({ chapter_id: 'not-a-uuid' }).success).toBe(false);
  });

  it('bounds the summary payload at 500 characters with a positive version', () => {
    const base = {
      work_id: uuid(),
      character_id: uuid(),
      summary: '',
      covered_count: 12,
      version: 1,
      updated_at: now
    };
    expect(characterMemorySummarySchema.safeParse(base).success).toBe(true);
    expect(characterMemorySummarySchema.safeParse({ ...base, summary: '中'.repeat(501) }).success).toBe(false);
    expect(characterMemorySummarySchema.safeParse({ ...base, version: 0 }).success).toBe(false);
    expect(characterMemorySummarySchema.safeParse({ ...base, covered_count: -1 }).success).toBe(false);
  });
});
