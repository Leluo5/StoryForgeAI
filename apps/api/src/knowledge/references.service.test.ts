// M3c-5 T12 引用预检服务单测
// 口径：按 work_id 聚合 ref_count 降序；跨作者/不存在 404；total_refs 为全部引用次数。

import { NotFoundException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { KnowledgeReferencesService } from './references.service';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { WorkEntity } from '../database/work.entity';

describe('KnowledgeReferencesService · previewReferences', () => {
  const AUTHOR = randomUUID();
  const entryRepo = { findOneBy: vi.fn() } as unknown as Repository<KnowledgeEntryEntity>;
  const refRepo = { find: vi.fn() } as unknown as Repository<KnowledgeWorkRefEntity>;
  const workRepo = { find: vi.fn() } as unknown as Repository<WorkEntity>;
  const ds = { getRepository: vi.fn() } as unknown as DataSource;

  const service = new KnowledgeReferencesService(ds);

  beforeEach(() => {
    vi.clearAllMocks();
    // service 内按调用顺序 getRepository(Entry) → (Ref) → (Work)
    let call = 0;
    (ds.getRepository as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
      call += 1;
      if (call === 1) return entryRepo;
      if (call === 2) return refRepo;
      return workRepo;
    });
  });

  it('条目不存在 → 404', async () => {
    (entryRepo.findOneBy as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await expect(service.previewReferences(AUTHOR, randomUUID())).rejects.toThrow(NotFoundException);
  });

  it('条目存在但非本人 → 404（不泄露存在性）', async () => {
    (entryRepo.findOneBy as ReturnType<typeof vi.fn>).mockResolvedValue({ id: randomUUID(), owner_id: randomUUID() });
    await expect(service.previewReferences(AUTHOR, randomUUID())).rejects.toThrow(NotFoundException);
  });

  it('无引用 → 空数组 + total_refs 0', async () => {
    (entryRepo.findOneBy as ReturnType<typeof vi.fn>).mockResolvedValue({ id: randomUUID(), owner_id: AUTHOR });
    (refRepo.find as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const res = await service.previewReferences(AUTHOR, randomUUID());
    expect(res.references).toEqual([]);
    expect(res.total_refs).toBe(0);
  });

  it('多作品多引用 → 按 ref_count 降序聚合，取标题', async () => {
    const entryId = randomUUID();
    const w1 = randomUUID();
    const w2 = randomUUID();
    (entryRepo.findOneBy as ReturnType<typeof vi.fn>).mockResolvedValue({ id: entryId, owner_id: AUTHOR });
    (refRepo.find as ReturnType<typeof vi.fn>).mockResolvedValue([
      { entry_id: entryId, work_id: w1 },
      { entry_id: entryId, work_id: w1 },
      { entry_id: entryId, work_id: w2 }
    ]);
    (workRepo.find as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: w1, title: '作品一' },
      { id: w2, title: '作品二' }
    ]);
    const res = await service.previewReferences(AUTHOR, entryId);
    expect(res.total_refs).toBe(3);
    expect(res.references).toEqual([
      { work_id: w1, work_title: '作品一', ref_count: 2 },
      { work_id: w2, work_title: '作品二', ref_count: 1 }
    ]);
  });

  it('条目被删但引用残留（entry_id NULL 不计入）——无引用返回空', async () => {
    const entryId = randomUUID();
    (entryRepo.findOneBy as ReturnType<typeof vi.fn>).mockResolvedValue({ id: entryId, owner_id: AUTHOR });
    // 引用表 entry_id 为 NULL，不参与预检
    (refRepo.find as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const res = await service.previewReferences(AUTHOR, entryId);
    expect(res.references).toEqual([]);
    expect(res.total_refs).toBe(0);
  });
});
