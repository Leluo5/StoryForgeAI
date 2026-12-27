import { describe, expect, it, beforeEach, vi } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { ModelConnectionService, CurlImportError } from './model-connection.service';
import { ModelSecretService } from './model-secret.service';
import { ModelConnectionEntity } from '../database/model-connection.entity';
import { ModelEntity } from '../database/model.entity';

const modelEntityKey = ModelEntity;
const connectionEntityKey = ModelConnectionEntity;

const KEY = Buffer.concat([Buffer.from([2]), Buffer.alloc(31, 5)]).toString('base64');
const AUTHOR = 'a1111111-1111-4111-8111-111111111111';
const OTHER_AUTHOR = 'c3333333-3333-4333-8333-333333333333';

function makeModel(overrides: Partial<ModelEntity> = {}): ModelEntity {
  return {
    id: 'b2222222-2222-4222-8222-222222222222',
    author_id: AUTHOR,
    name: 'GPT-4o Mini',
    provider: 'openai',
    model_id: 'gpt-4o-mini',
    context_window: 128000,
    supports_tools: true,
    supports_vision: true,
    input_price: '0.15',
    output_price: '0.6',
    currency: 'USD',
    status: 'active',
    sort_order: 10,
    created_at: new Date('2026-01-01'),
    updated_at: new Date('2026-01-01'),
    ...overrides
  } as ModelEntity;
}

function makeConnection(overrides: Partial<ModelConnectionEntity> = {}): ModelConnectionEntity {
  return {
    id: 'd4444444-4444-4444-8444-444444444444',
    model_catalog_id: 'b2222222-2222-4222-8222-222222222222',
    connection_type: 'curl_openai_chat',
    template_ciphertext: 'mcurl:1:iv:tag:ct',
    key_version: 1,
    summary: {
      method: 'POST',
      host: 'api.openai.com',
      path: '/v1/chat/completions',
      headers: ['authorization', 'content-type'],
      body_fields: ['model', 'messages'],
      model: 'gpt-4o-mini',
      auth: 'bearer',
      has_credential: true
    },
    created_at: new Date('2026-01-01'),
    updated_at: new Date('2026-01-01'),
    ...overrides
  } as ModelConnectionEntity;
}

const VALID_CURL = [
  'curl -X POST https://api.openai.com/v1/chat/completions',
  '  -H "Authorization: Bearer sk-123"',
  '  -H "Content-Type: application/json"',
  '  -d \'{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hi"}]}\''
].join(' \\\n');

function fakeRepo<T>(base?: T) {
  const findOneBy = vi.fn().mockResolvedValue(null);
  const create = vi.fn().mockImplementation(() => ({ ...(base as T) }));
  const save = vi.fn().mockImplementation(async (e: T) => e);
  const findOne = vi.fn().mockResolvedValue(null);
  return { findOneBy, create, save, findOne };
}

describe('ModelConnectionService', () => {
  let secret: ModelSecretService;
  let repo: ReturnType<typeof fakeRepo>;
  let modelRepo: ReturnType<typeof fakeRepo>;
  let manager: { getRepository: ReturnType<typeof vi.fn> };
  let dataSource: { transaction: ReturnType<typeof vi.fn>; getRepository: ReturnType<typeof vi.fn> };
  let audit: { record: ReturnType<typeof vi.fn> };
  let service: ModelConnectionService;

  beforeEach(() => {
    secret = new ModelSecretService({ MODEL_CONFIG_ENC_KEY: KEY });
    repo = fakeRepo();
    modelRepo = fakeRepo();
    manager = {
      getRepository: vi.fn().mockImplementation((entity: unknown) => (entity === modelEntityKey ? modelRepo : repo))
    };
    dataSource = {
      transaction: vi.fn().mockImplementation(async (cb: (m: typeof manager) => Promise<unknown>) => cb(manager)),
      getRepository: vi.fn()
    };
    audit = { record: vi.fn().mockResolvedValue(undefined) };
    service = new ModelConnectionService(dataSource as never, secret, audit as never);
  });

  describe('preview', () => {
    it('returns summary + suggested without writing', async () => {
      const result = await service.preview(VALID_CURL);
      expect(result.summary.host).toBe('api.openai.com');
      expect(result.summary.auth).toBe('bearer');
      expect(result.suggested.model_id).toBe('gpt-4o-mini');
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('maps unsupported shape to CURL_PROTOCOL_UNSUPPORTED', () => {
      let caught: unknown;
      try {
        service.preview('curl -X GET https://api.openai.com/v1/models');
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(CurlImportError);
      expect((caught as CurlImportError).code).toBe('CURL_PROTOCOL_UNSUPPORTED');
    });
  });

  describe('import', () => {
    it('creates a model + connection in one transaction, no bindings, audits', async () => {
      modelRepo.findOneBy.mockResolvedValue(null);
      const result = await service.import(AUTHOR, {
        curl: VALID_CURL,
        name: 'GPT-4o Mini',
        model_id: 'gpt-4o-mini'
      });
      expect(result.connection_type).toBe('curl_openai_chat');
      expect(result.summary.host).toBe('api.openai.com');
      // 模型目录创建 + 连接创建各一次
      expect(modelRepo.save).toHaveBeenCalledTimes(1);
      expect(repo.save).toHaveBeenCalledTimes(1);
      // 审计连接创建
      expect(audit.record).toHaveBeenCalled();
    });

    it('conflicts when model_id already exists for the author', async () => {
      modelRepo.findOneBy.mockResolvedValue(makeModel());
      await expect(
        service.import(AUTHOR, { curl: VALID_CURL, name: 'dup', model_id: 'gpt-4o-mini' })
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('propagates CurlProtocolError when template invalid', async () => {
      modelRepo.findOneBy.mockResolvedValue(null);
      await expect(
        service.import(AUTHOR, { curl: 'curl -X POST https://api.openai.com/v1/models -d \'{"model":"m"}\'', name: 'x', model_id: 'm' })
      ).rejects.toThrow();
    });
  });

  describe('replace', () => {
    it('replaces connection template for owned model', async () => {
      const model = makeModel();
      modelRepo.findOneBy.mockResolvedValue(model);
      repo.findOneBy.mockResolvedValue(makeConnection());
      const result = await service.replace(AUTHOR, model.id, { curl: VALID_CURL });
      expect(result.summary.host).toBe('api.openai.com');
      expect(repo.save).toHaveBeenCalled();
      // 审计更新
      expect(audit.record).toHaveBeenCalled();
    });

    it('404 for non-owned model', async () => {
      modelRepo.findOneBy.mockResolvedValue(null);
      await expect(service.replace(AUTHOR, 'x', { curl: VALID_CURL })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('404 when model has no connection', async () => {
      modelRepo.findOneBy.mockResolvedValue(makeModel());
      repo.findOneBy.mockResolvedValue(null);
      await expect(service.replace(AUTHOR, 'x', { curl: VALID_CURL })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('fails when encryption not configured', async () => {
      const noSecret = new ModelSecretService({});
      const svc = new ModelConnectionService(dataSource as never, noSecret, audit as never);
      await expect(svc.replace(AUTHOR, 'x', { curl: VALID_CURL })).rejects.toThrow();
    });
  });
});
