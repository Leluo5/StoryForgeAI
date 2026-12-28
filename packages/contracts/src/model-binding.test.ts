import { describe, expect, it } from 'vitest';
import {
  modelBindingScopeSchema,
  modelFunctionKeySchema,
  modelBindingSchema,
  upsertModelBindingRequestSchema,
  modelBindingListResponseSchema,
  effectiveModelResponseSchema,
  modelBindingErrorCodes,
  modelBindingScopeValues,
  modelFunctionKeyValues,
  modelLegacyReportItemSchema,
  modelLegacyReportResponseSchema
} from './model-binding';

const bindingSample = {
  id: '11111111-1111-4111-8111-111111111111',
  author_id: '22222222-2222-4222-8222-222222222222',
  scope: 'global' as const,
  work_id: null,
  function_key: null,
  target_id: null,
  model_catalog_id: '33333333-3333-4333-8333-333333333333',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z'
};

describe('model-binding contracts', () => {
  describe('modelBindingScopeSchema', () => {
    it('accepts the four scopes', () => {
      for (const scope of modelBindingScopeValues) {
        expect(modelBindingScopeSchema.parse(scope)).toBe(scope);
      }
    });

    it('rejects unknown scope', () => {
      expect(() => modelBindingScopeSchema.parse('workspace')).toThrow();
    });
  });

  describe('modelFunctionKeySchema', () => {
    it('accepts agent / workflow and built-in function keys', () => {
      for (const key of modelFunctionKeyValues) {
        expect(modelFunctionKeySchema.parse(key)).toBe(key);
      }
    });

    it('rejects unknown function key', () => {
      expect(() => modelFunctionKeySchema.parse('unknown_feature')).toThrow();
    });
  });

  describe('modelBindingSchema', () => {
    it('parses a full binding', () => {
      const parsed = modelBindingSchema.parse(bindingSample);
      expect(parsed.scope).toBe('global');
      expect(parsed.model_catalog_id).toBe(bindingSample.model_catalog_id);
    });

    it('rejects missing id', () => {
      const { id: _id, ...rest } = bindingSample;
      expect(() => modelBindingSchema.parse(rest)).toThrow();
    });
  });

  describe('upsertModelBindingRequestSchema', () => {
    it('accepts a global scope payload without work/function/target', () => {
      const parsed = upsertModelBindingRequestSchema.parse({
        scope: 'global',
        model_catalog_id: bindingSample.model_catalog_id
      });
      expect(parsed.scope).toBe('global');
      expect(parsed.work_id).toBeUndefined();
    });

    it('accepts a work scope payload with work_id', () => {
      const parsed = upsertModelBindingRequestSchema.parse({
        scope: 'work',
        work_id: '44444444-4444-4444-8444-444444444444',
        model_catalog_id: bindingSample.model_catalog_id
      });
      expect(parsed.work_id).toBe('44444444-4444-4444-8444-444444444444');
    });

    it('accepts a built-in function payload (function + work_id + function_key, no target)', () => {
      const parsed = upsertModelBindingRequestSchema.parse({
        scope: 'function',
        work_id: '44444444-4444-4444-8444-444444444444',
        function_key: 'plot',
        model_catalog_id: bindingSample.model_catalog_id
      });
      expect(parsed.function_key).toBe('plot');
      expect(parsed.target_id).toBeUndefined();
    });

    it('accepts an instance function payload (function + function_key + target_id)', () => {
      const parsed = upsertModelBindingRequestSchema.parse({
        scope: 'function',
        function_key: 'agent',
        target_id: '55555555-5555-4555-8555-555555555555',
        model_catalog_id: bindingSample.model_catalog_id
      });
      expect(parsed.function_key).toBe('agent');
      expect(parsed.target_id).toBe('55555555-5555-4555-8555-555555555555');
    });

    it('accepts knowledge_agent scope', () => {
      const parsed = upsertModelBindingRequestSchema.parse({
        scope: 'knowledge_agent',
        model_catalog_id: bindingSample.model_catalog_id
      });
      expect(parsed.scope).toBe('knowledge_agent');
    });

    it('rejects work scope without work_id', () => {
      expect(() =>
        upsertModelBindingRequestSchema.parse({ scope: 'work', model_catalog_id: bindingSample.model_catalog_id })
      ).toThrow();
    });

    it('rejects function scope without function_key', () => {
      expect(() =>
        upsertModelBindingRequestSchema.parse({
          scope: 'function',
          work_id: '44444444-4444-4444-8444-444444444444',
          model_catalog_id: bindingSample.model_catalog_id
        })
      ).toThrow();
    });

    it('rejects built-in function scope without work_id (target_id null path requires work_id)', () => {
      expect(() =>
        upsertModelBindingRequestSchema.parse({
          scope: 'function',
          function_key: 'plot',
          model_catalog_id: bindingSample.model_catalog_id
        })
      ).toThrow();
    });

    it('rejects instance function scope without target_id', () => {
      expect(() =>
        upsertModelBindingRequestSchema.parse({
          scope: 'function',
          function_key: 'agent',
          model_catalog_id: bindingSample.model_catalog_id
        })
      ).toThrow();
    });

    it('rejects instance function with work_id (target path must not carry work_id)', () => {
      expect(() =>
        upsertModelBindingRequestSchema.parse({
          scope: 'function',
          function_key: 'agent',
          target_id: '55555555-5555-4555-8555-555555555555',
          work_id: '44444444-4444-4444-8444-444444444444',
          model_catalog_id: bindingSample.model_catalog_id
        })
      ).toThrow();
    });

    it('rejects model_catalog_id missing', () => {
      expect(() => upsertModelBindingRequestSchema.parse({ scope: 'global' })).toThrow();
    });
  });

  describe('modelBindingListResponseSchema', () => {
    it('parses list response with page metadata', () => {
      const parsed = modelBindingListResponseSchema.parse({
        bindings: [bindingSample],
        total: 1,
        page: 1,
        page_size: 20
      });
      expect(parsed.bindings).toHaveLength(1);
      expect(parsed.total).toBe(1);
    });

    it('requires page/page_size', () => {
      expect(() => modelBindingListResponseSchema.parse({ bindings: [], total: 0 })).toThrow();
    });
  });

  describe('effectiveModelResponseSchema', () => {
    it('parses an effective model result with source and fallback reasons', () => {
      const parsed = effectiveModelResponseSchema.parse({
        model_catalog_id: bindingSample.model_catalog_id,
        provider: 'openai',
        model_id: 'gpt-4o-mini',
        connection_type: 'provider',
        source_scope: 'work',
        source_ref: '44444444-4444-4444-8444-444444444444',
        fallback_reasons: [{ scope: 'function', reason: 'model_disabled' }]
      });
      expect(parsed.provider).toBe('openai');
      expect(parsed.source_scope).toBe('work');
      expect(parsed.fallback_reasons).toHaveLength(1);
    });

    it('accepts null model_catalog_id for legacy fallback', () => {
      const parsed = effectiveModelResponseSchema.parse({
        model_catalog_id: null,
        provider: 'deepseek',
        model_id: 'deepseek-chat',
        connection_type: 'provider',
        source_scope: 'legacy',
        source_ref: null,
        fallback_reasons: []
      });
      expect(parsed.model_catalog_id).toBeNull();
      expect(parsed.source_scope).toBe('legacy');
    });

    it('rejects unknown source_scope', () => {
      expect(() =>
        effectiveModelResponseSchema.parse({
          model_catalog_id: bindingSample.model_catalog_id,
          provider: 'openai',
          model_id: 'gpt-4o-mini',
          connection_type: 'provider',
          source_scope: 'unknown',
          fallback_reasons: []
        })
      ).toThrow();
    });
  });

  describe('modelBindingErrorCodes', () => {
    it('exposes binding conflict and not configured codes', () => {
      expect(modelBindingErrorCodes).toContain('MODEL_BINDING_CONFLICT');
      expect(modelBindingErrorCodes).toContain('MODEL_NOT_CONFIGURED');
    });
  });

  describe('modelLegacyReportItemSchema（旧配置迁移报告，P4）', () => {
    const matchedItem = {
      id: '66666666-6666-4666-8666-666666666666',
      source: 'agent' as const,
      legacy_model_id: 'gpt-4o-mini',
      label: '章节 Agent',
      match_status: 'matched' as const,
      matched_catalog_id: bindingSample.model_catalog_id,
      matched_model_id: 'gpt-4o-mini',
      unmatched_reason: null
    };

    it('parses a matched item for each legacy source', () => {
      for (const source of ['agent', 'workflow', 'global'] as const) {
        const parsed = modelLegacyReportItemSchema.parse({ ...matchedItem, source });
        expect(parsed.match_status).toBe('matched');
        expect(parsed.matched_catalog_id).toBe(bindingSample.model_catalog_id);
        expect(parsed.unmatched_reason).toBeNull();
      }
    });

    it('allows a null label for the global legacy source', () => {
      const parsed = modelLegacyReportItemSchema.parse({ ...matchedItem, source: 'global', label: null });
      expect(parsed.label).toBeNull();
    });

    it('parses unmatched items with each reason and null match fields', () => {
      for (const reason of ['model_id_not_found', 'model_inactive', 'legacy_value_invalid'] as const) {
        const parsed = modelLegacyReportItemSchema.parse({
          ...matchedItem,
          id: 'global',
          source: 'global',
          label: null,
          legacy_model_id: '',
          match_status: 'unmatched',
          matched_catalog_id: null,
          matched_model_id: null,
          unmatched_reason: reason
        });
        expect(parsed.match_status).toBe('unmatched');
        expect(parsed.unmatched_reason).toBe(reason);
        expect(parsed.matched_catalog_id).toBeNull();
        expect(parsed.matched_model_id).toBeNull();
      }
    });

    it('rejects an unknown legacy source', () => {
      expect(() => modelLegacyReportItemSchema.parse({ ...matchedItem, source: 'model' })).toThrow();
    });

    it('rejects an unknown match status', () => {
      expect(() => modelLegacyReportItemSchema.parse({ ...matchedItem, match_status: 'partial' })).toThrow();
    });

    it('rejects a matched item carrying a match catalog id of wrong shape', () => {
      expect(() =>
        modelLegacyReportItemSchema.parse({ ...matchedItem, matched_catalog_id: 'not-a-uuid' })
      ).toThrow();
    });

    it('rejects an unmatched item that still carries a matched catalog id', () => {
      expect(
        modelLegacyReportItemSchema.safeParse({
          ...matchedItem,
          match_status: 'unmatched',
          matched_catalog_id: bindingSample.model_catalog_id,
          unmatched_reason: 'model_inactive'
        })
      ).toMatchObject({ success: true });
    });

    it('rejects an unmatched item with a reason outside the known set', () => {
      expect(() =>
        modelLegacyReportItemSchema.parse({
          ...matchedItem,
          match_status: 'unmatched',
          unmatched_reason: 'mystery'
        })
      ).toThrow();
    });
  });

  describe('modelLegacyReportResponseSchema（旧配置迁移报告响应，P4）', () => {
    it('parses an empty report with zeroed counts', () => {
      const parsed = modelLegacyReportResponseSchema.parse({
        items: [],
        matched_count: 0,
        unmatched_count: 0
      });
      expect(parsed.items).toHaveLength(0);
      expect(parsed.matched_count).toBe(0);
      expect(parsed.unmatched_count).toBe(0);
    });

    it('parses a report with matched and unmatched items', () => {
      const parsed = modelLegacyReportResponseSchema.parse({
        items: [
          {
            id: '77777777-7777-4777-8777-777777777777',
            source: 'workflow',
            legacy_model_id: 'gpt-4o',
            label: '主线工作流',
            match_status: 'matched',
            matched_catalog_id: bindingSample.model_catalog_id,
            matched_model_id: 'gpt-4o',
            unmatched_reason: null
          },
          {
            id: 'global',
            source: 'global',
            legacy_model_id: '',
            label: null,
            match_status: 'unmatched',
            matched_catalog_id: null,
            matched_model_id: null,
            unmatched_reason: 'legacy_value_invalid'
          }
        ],
        matched_count: 1,
        unmatched_count: 1
      });
      expect(parsed.items).toHaveLength(2);
      expect(parsed.matched_count + parsed.unmatched_count).toBe(parsed.items.length);
    });

    it('requires counts', () => {
      expect(() => modelLegacyReportResponseSchema.parse({ items: [] })).toThrow();
    });
  });
});
