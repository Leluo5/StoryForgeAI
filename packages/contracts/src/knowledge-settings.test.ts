import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_TRUST_AUTO_TAG_DEFAULT,
  KNOWLEDGE_TRUST_AUTO_TAG_KEY,
  knowledgeSettingsSchema,
  updateKnowledgeSettingsRequestSchema
} from './knowledge-settings';

describe('D-6 信任自动标设置契约', () => {
  it('默认 off，逻辑键固定', () => {
    expect(KNOWLEDGE_TRUST_AUTO_TAG_DEFAULT).toBe(false);
    expect(KNOWLEDGE_TRUST_AUTO_TAG_KEY).toBe('settings.knowledge.trust_auto_tag');
  });

  it('响应形状只含 trust_auto_tag 布尔', () => {
    expect(knowledgeSettingsSchema.parse({ trust_auto_tag: true })).toEqual({ trust_auto_tag: true });
    expect(() => knowledgeSettingsSchema.parse({})).toThrow();
    expect(() => knowledgeSettingsSchema.parse({ trust_auto_tag: 'true' })).toThrow();
    expect(() => knowledgeSettingsSchema.parse({ trust_auto_tag: false, extra: 1 })).toThrow();
  });

  it('PUT 请求必须显式给出布尔值', () => {
    expect(updateKnowledgeSettingsRequestSchema.parse({ trust_auto_tag: false })).toEqual({
      trust_auto_tag: false
    });
    expect(() => updateKnowledgeSettingsRequestSchema.parse({})).toThrow();
    expect(() => updateKnowledgeSettingsRequestSchema.parse({ trust_auto_tag: 1 })).toThrow();
  });
});
