import { describe, expect, it } from 'vitest';
import {
  bindingModeSchema,
  profileOverrideFieldSchema,
  profileDiffSchema,
  profileOverridesSchema,
  setProfileBindingSchema
} from './character-binding';

describe('character binding contracts', () => {
  it('defines the three binding modes and rejects unknowns', () => {
    expect(bindingModeSchema.options).toEqual(['global', 'instance', 'merged']);
    expect(bindingModeSchema.safeParse('merged').success).toBe(true);
    expect(bindingModeSchema.safeParse('hybrid').success).toBe(false);
  });

  it('whitelists exactly the seven override fields', () => {
    expect(profileOverrideFieldSchema.options).toEqual([
      'name',
      'identity',
      'background',
      'personality',
      'speech_style',
      'abilities',
      'notes'
    ]);
    expect(profileOverrideFieldSchema.safeParse('arc').success).toBe(false);
    expect(profileOverrideFieldSchema.safeParse('key_quotes').success).toBe(false);
  });

  it('rejects override objects with non-whitelisted keys', () => {
    expect(
      profileOverridesSchema.safeParse({ personality: '沉稳' }).success
    ).toBe(true);
    expect(
      profileOverridesSchema.safeParse({ arc: '不该可覆盖' }).success
    ).toBe(false);
    expect(
      profileOverridesSchema.safeParse({ key_quotes: ['x'] }).success
    ).toBe(false);
  });

  it('enforces per-field length limits', () => {
    expect(profileOverridesSchema.safeParse({ name: '中'.repeat(61) }).success).toBe(false);
    expect(profileOverridesSchema.safeParse({ name: '中'.repeat(60) }).success).toBe(true);
    expect(profileOverridesSchema.safeParse({ personality: '中'.repeat(2001) }).success).toBe(false);
    expect(profileOverridesSchema.safeParse({ abilities: ['x', 'y'] }).success).toBe(true);
  });

  it('defaults binding mode to merged and caps clear_overrides', () => {
    const parsed = setProfileBindingSchema.parse({});
    expect(parsed.binding_mode).toBe('merged');
    expect(
      setProfileBindingSchema.safeParse({ clear_overrides: ['name', 'identity', 'background', 'personality', 'speech_style', 'abilities', 'notes', 'arc'] }).success
    ).toBe(false);
    expect(
      setProfileBindingSchema.safeParse({ binding_mode: 'instance', source_character_id: null }).success
    ).toBe(true);
  });

  it('rejects strict mode unknown keys', () => {
    expect(setProfileBindingSchema.safeParse({ binding_mode: 'merged', unknown_key: 1 }).success).toBe(false);
  });

  it('interprets diff source as global / override / absent with nullable values', () => {
    const base = {
      field: 'personality',
      global_value: '沉默',
      instance_value: null,
      effective_value: '沉默',
      source: 'global'
    };
    expect(profileDiffSchema.safeParse(base).success).toBe(true);
    expect(profileDiffSchema.safeParse({ ...base, source: 'override' }).success).toBe(true);
    expect(profileDiffSchema.safeParse({ ...base, source: 'absent' }).success).toBe(true);
    expect(profileDiffSchema.safeParse({ ...base, source: 'mixed' }).success).toBe(false);
    expect(profileDiffSchema.safeParse({ ...base, field: '' }).success).toBe(false);
  });
});
