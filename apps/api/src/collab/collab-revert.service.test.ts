import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { RoleProfileWritebackEntity } from '../database/role-profile-writeback.entity';
import { RoleProfileWritebackFieldEntity } from '../database/role-profile-writeback-field.entity';
import { AiTaskEntity } from '../database/ai-task.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { CollabRevertService } from './collab-revert.service';
import { CharacterProfileResolver } from '../character/character-profile.resolver';
import { env } from '../config/env';

// T15 撤销服务单测：真实 DB fixture，直接 new 服务（不经 DI）。

let fixture: WritingFixture;
let service: CollabRevertService;

beforeEach(async () => {
  vi.clearAllMocks();
  fixture = await createWritingFixture();
  service = new CollabRevertService(fixture.dataSource);
});

afterEach(() => destroyWritingFixture(fixture));

async function seedCharacter(
  workId: string,
  fields: Partial<Pick<CharacterEntity, 'identity' | 'personality'>> & {
    profile_mode?: 'detached' | 'linked';
    source_character_id?: string | null;
    profile_overrides?: Record<string, unknown>;
    version?: number;
  }
): Promise<string> {
  const repo = fixture.dataSource.getRepository(CharacterEntity);
  const c = await repo.save(repo.create({
    id: randomUUID(),
    work_id: workId,
    name: '林默',
    name_key: '林默',
    identity: fields.identity ?? '边城少年',
    personality: fields.personality ?? '坚韧',
    experience: '经历内容',
    status: 'active',
    // RA-0 双层模型：默认 detached，linked 用例显式传入
    profile_mode: fields.profile_mode ?? 'detached',
    source_character_id: fields.source_character_id ?? null,
    profile_overrides: fields.profile_overrides ?? {},
    ...(fields.version !== undefined ? { version: fields.version } : {}),
    profile_linked_at: null
  }));
  return c.id;
}

/** 造一条 ready 的全局知识条目（linked 角色的档案源） */
async function createGlobalEntry(structured: Record<string, unknown>): Promise<string> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  const entry = await repo.save(repo.create({
    id: randomUUID(),
    owner_id: fixture.authorId,
    library_scope: 'global',
    work_id: null,
    entry_type: 'character',
    type_source: 'manual',
    title: '全局角色档案',
    title_key: randomUUID(),
    original_text: '原始素材',
    content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
    search_text: '',
    structured,
    structure_status: 'ready',
    deleted_at: null,
    origin: 'manual',
    version: 1
  }));
  return entry.id;
}

async function seedTask(workId: string, charId: string): Promise<string> {
  const repo = fixture.dataSource.getRepository(AiTaskEntity);
  const t = await repo.save(repo.create({
    id: randomUUID(),
    idempotency_key: randomUUID(),
    work_id: workId,
    chapter_id: null,
    scope: 'role_profile',
    channel: 'flowise',
    tool: 'role_profile',
    agent_id: null,
    input_summary: { character_id: charId, fields: ['identity', 'personality'], instruction: '补充角色' },
    base_version: 0,
    status: 'succeeded',
    created_by: fixture.authorId
  }));
  return t.id;
}

async function seedWriteback(
  workId: string,
  charId: string,
  taskId: string,
  fields: Array<{ key: string; before: unknown; after: unknown; status?: string }>,
  opts: { appliedMode?: 'detached' | 'overrides' } = {}
): Promise<{ writebackId: string; fieldIds: string[] }> {
  const wbRepo = fixture.dataSource.getRepository(RoleProfileWritebackEntity);
  const wb = await wbRepo.save(wbRepo.create({
    id: randomUUID(),
    task_id: taskId,
    work_id: workId,
    character_id: charId,
    channel: 'flowise',
    status: 'applied',
    applied_version: 2,
    applied_by: fixture.authorId,
    ...(opts.appliedMode !== undefined ? { applied_mode: opts.appliedMode } : {})
  }));
  const fieldRepo = fixture.dataSource.getRepository(RoleProfileWritebackFieldEntity);
  const fieldIds: string[] = [];
  for (const f of fields) {
    const row = await fieldRepo.save(fieldRepo.create({
      id: randomUUID(),
      writeback_id: wb.id,
      field_key: f.key,
      before_value: f.before,
      after_value: f.after,
      status: f.status ?? 'applied'
    }));
    fieldIds.push(row.id);
  }
  return { writebackId: wb.id, fieldIds };
}

describe('CollabRevertService (T15 按字段撤销)', () => {
  it('成功撤销：恢复 before_value + version+1 + 字段行 reverted + 写回单 reverted', async () => {
    const charId = await seedCharacter(fixture.workId, { identity: '边城少年·新', personality: '坚韧·新' });
    const taskId = await seedTask(fixture.workId, charId);
    // 单字段写回单：撤销唯一字段后整体 reverted
    const { writebackId } = await seedWriteback(fixture.workId, charId, taskId, [
      { key: 'identity', before: '边城少年', after: '边城少年·新' }
    ]);

    const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');

    expect(result.writebackStatus).toBe('reverted');
    expect(result.fieldStatus).toBe('reverted');
    expect(result.restoredValue).toBe('边城少年');
    // 手工 seed 角色 version 默认 1，撤销 +1 → 2
    expect(result.version).toBe(2);

    const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
    expect(character.identity).toBe('边城少年');
    expect(character.personality).toBe('坚韧·新');
    expect(character.version).toBe(2);

    const wb = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).findOneByOrFail({ id: writebackId });
    expect(wb.status).toBe('reverted');
  });

  it('部分字段撤销 → partially_reverted', async () => {
    const charId = await seedCharacter(fixture.workId, { identity: '边城少年·新', personality: '坚韧·新' });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId } = await seedWriteback(fixture.workId, charId, taskId, [
      { key: 'identity', before: '边城少年', after: '边城少年·新' },
      { key: 'personality', before: '坚韧', after: '坚韧·新' }
    ]);

    const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');
    expect(result.writebackStatus).toBe('partially_reverted');
    const wb = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).findOneByOrFail({ id: writebackId });
    expect(wb.status).toBe('partially_reverted');
  });

  it('冲突（当前值 ≠ after_value）→ 返回 conflict，字段与版本不变', async () => {
    // 角色当前 identity 被再次修改为 '改后'，与 after_value '边城少年·新' 不符
    const charId = await seedCharacter(fixture.workId, { identity: '改后', personality: '坚韧·新' });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId } = await seedWriteback(fixture.workId, charId, taskId, [
      { key: 'identity', before: '边城少年', after: '边城少年·新' }
    ]);

    const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');

    expect(result.conflict).toEqual({ field_key: 'identity', current_value: '改后', after_value: '边城少年·新' });
    expect(result.version).toBe(1);
    const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
    expect(character.identity).toBe('改后');
    expect(character.version).toBe(1);
  });

  it('重复撤销幂等：字段已 reverted → 返回当前状态，不再次恢复', async () => {
    const charId = await seedCharacter(fixture.workId, { identity: '边城少年', personality: '坚韧·新' });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId } = await seedWriteback(fixture.workId, charId, taskId, [
      { key: 'identity', before: '边城少年', after: '边城少年·新', status: 'reverted' }
    ]);

    const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');
    expect(result.fieldStatus).toBe('reverted');
    expect(result.version).toBe(1); // 未再次 +1
    const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
    expect(character.version).toBe(1);
  });

  it('字段行不存在 → COLLAB_FIELD_NOT_ALLOWED', async () => {
    const charId = await seedCharacter(fixture.workId, { identity: '边城少年·新' });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId } = await seedWriteback(fixture.workId, charId, taskId, [
      { key: 'personality', before: '坚韧', after: '坚韧·新' }
    ]);
    await expect(service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity'))
      .rejects.toMatchObject({ code: 'COLLAB_FIELD_NOT_ALLOWED' });
  });

  it('写回单不属于该作品 → 拒绝', async () => {
    const charId = await seedCharacter(fixture.workId, { identity: '边城少年·新' });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId } = await seedWriteback(fixture.workId, charId, taskId, [
      { key: 'identity', before: '边城少年', after: '边城少年·新' }
    ]);
    await expect(service.revertField(fixture.authorId, '00000000-0000-0000-0000-000000000000', writebackId, 'identity'))
      .rejects.toMatchObject({ code: 'COLLAB_TEST_ROLE_MISMATCH' });
  });
});

describe('CollabRevertService (RA-0 F11 applied_mode 分流)', () => {
  it('overrides 写回单：撤销移除覆盖键回落继承，不写现有列', async () => {
    const entryId = await createGlobalEntry({ identity: '全局身份' });
    const charId = await seedCharacter(fixture.workId, {
      identity: '列身份',
      personality: '列性格',
      profile_mode: 'linked',
      source_character_id: entryId,
      profile_overrides: { identity: 'AI身份' },
      version: 2
    });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId } = await seedWriteback(
      fixture.workId, charId, taskId,
      [{ key: 'identity', before: '全局身份', after: 'AI身份' }],
      { appliedMode: 'overrides' }
    );

    const originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = true;
    try {
      const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');

      expect(result.writebackStatus).toBe('reverted');
      expect(result.fieldStatus).toBe('reverted');
      expect(result.restoredValue).toBe('全局身份');
      expect(result.version).toBe(3);

      const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
      // 不写现有列（原路径是覆盖层）
      expect(character.identity).toBe('列身份');
      expect(character.personality).toBe('列性格');
      // 移除覆盖键 → 回落继承
      expect(character.profile_overrides).toEqual({});
      expect(character.version).toBe(3);

      // 生效值 = 全局继承值
      const resolved = await new CharacterProfileResolver(fixture.dataSource)
        .resolve(fixture.authorId, fixture.workId, [character]);
      expect(resolved.get(charId)?.merged.identity).toBe('全局身份');

      const wb = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).findOneByOrFail({ id: writebackId });
      expect(wb.status).toBe('reverted');
    } finally {
      env.CHARACTER_PROFILE_LINKING = originalFlag;
    }
  });

  it('继承回落语义：全局档案已变更，撤销移除键后展示新全局值（不固化 before_value）', async () => {
    const entryId = await createGlobalEntry({ identity: '全局身份' });
    const charId = await seedCharacter(fixture.workId, {
      identity: '列身份',
      personality: '列性格',
      profile_mode: 'linked',
      source_character_id: entryId,
      profile_overrides: { identity: 'AI身份' },
      version: 2
    });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId } = await seedWriteback(
      fixture.workId, charId, taskId,
      [{ key: 'identity', before: '全局身份', after: 'AI身份' }],
      { appliedMode: 'overrides' }
    );

    // 写回后全局档案又变了
    const entryRepo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
    const entry = await entryRepo.findOneByOrFail({ id: entryId });
    entry.structured = { ...entry.structured, identity: '全局新身份' };
    await entryRepo.save(entry);

    const originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = true;
    try {
      // 覆盖层仍等于 after_value：全局变更本身不构成冲突
      const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');
      expect(result.writebackStatus).toBe('reverted');
      expect(result.restoredValue).toBe('全局身份');

      const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
      // 移除键回落继承，而非把 before_value 固化进覆盖层/列
      expect(character.profile_overrides).toEqual({});
      expect(character.identity).toBe('列身份');
      expect(character.version).toBe(3);

      // 生效值 = 新的全局值（既不是 after_value，也不是写回前的旧全局值）
      const resolved = await new CharacterProfileResolver(fixture.dataSource)
        .resolve(fixture.authorId, fixture.workId, [character]);
      expect(resolved.get(charId)?.merged.identity).toBe('全局新身份');
    } finally {
      env.CHARACTER_PROFILE_LINKING = originalFlag;
    }
  });

  it('冲突比对用合并有效值：覆盖被外部清除后按全局有效值 409', async () => {
    const entryId = await createGlobalEntry({ identity: '全局身份' });
    const charId = await seedCharacter(fixture.workId, {
      identity: '列身份',
      personality: '列性格',
      profile_mode: 'linked',
      source_character_id: entryId,
      profile_overrides: { identity: 'AI身份' },
      version: 2
    });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId, fieldIds } = await seedWriteback(
      fixture.workId, charId, taskId,
      [{ key: 'identity', before: '全局身份', after: 'AI身份' }],
      { appliedMode: 'overrides' }
    );

    // 外部清除覆盖（等效 clear_overrides）→ 有效值回落全局
    const charRepo = fixture.dataSource.getRepository(CharacterEntity);
    const c = await charRepo.findOneByOrFail({ id: charId });
    c.profile_overrides = {};
    await charRepo.save(c);

    const originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = true;
    try {
      const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');
      // current_value 是全局有效值（列值是「列身份」，直接读列会报错值）→ 证明按有效值比对
      expect(result.conflict).toEqual({
        field_key: 'identity',
        current_value: '全局身份',
        after_value: 'AI身份'
      });
      expect(result.version).toBe(2);
      expect(result.restoredValue).toBeNull();

      const character = await charRepo.findOneByOrFail({ id: charId });
      expect(character.identity).toBe('列身份');
      expect(character.profile_overrides).toEqual({});
      expect(character.version).toBe(2);
      const field = await fixture.dataSource.getRepository(RoleProfileWritebackFieldEntity).findOneByOrFail({ id: fieldIds[0]! });
      expect(field.status).toBe('applied');
      const wb = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).findOneByOrFail({ id: writebackId });
      expect(wb.status).toBe('applied');
    } finally {
      env.CHARACTER_PROFILE_LINKING = originalFlag;
    }
  });

  it('冲突比对用合并有效值：detached 写回后角色改为 linked，按全局有效值 409（读列会漏判）', async () => {
    const entryId = await createGlobalEntry({ identity: '全局身份' });
    // detached 写回：列值已被写成 after_value
    const charId = await seedCharacter(fixture.workId, {
      identity: 'AI身份',
      personality: '坚韧',
      profile_mode: 'detached',
      version: 2
    });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId, fieldIds } = await seedWriteback(
      fixture.workId, charId, taskId,
      [{ key: 'identity', before: '边城少年', after: 'AI身份' }],
      { appliedMode: 'detached' }
    );

    // 模式切换：改为 linked 并挂上全局档案（列值仍 = after_value）
    const charRepo = fixture.dataSource.getRepository(CharacterEntity);
    const c = await charRepo.findOneByOrFail({ id: charId });
    c.profile_mode = 'linked';
    c.source_character_id = entryId;
    await charRepo.save(c);

    const originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = true;
    try {
      const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');
      // 直接读列（'AI身份'）== after_value 不会冲突；按合并有效值（全局）必须 409
      expect(result.conflict).toEqual({
        field_key: 'identity',
        current_value: '全局身份',
        after_value: 'AI身份'
      });
      expect(result.version).toBe(2);

      const character = await charRepo.findOneByOrFail({ id: charId });
      expect(character.identity).toBe('AI身份');
      expect(character.profile_mode).toBe('linked');
      expect(character.version).toBe(2);
      const field = await fixture.dataSource.getRepository(RoleProfileWritebackFieldEntity).findOneByOrFail({ id: fieldIds[0]! });
      expect(field.status).toBe('applied');
    } finally {
      env.CHARACTER_PROFILE_LINKING = originalFlag;
    }
  });

  it('模式切换（overrides→detached）：撤销仍按原路径移除覆盖，不写现有列', async () => {
    const entryId = await createGlobalEntry({ identity: '全局身份' });
    // linked 期间写回覆盖；随后模式切换（合并结果已快照回列，§7.3 回滚流程）
    const charId = await seedCharacter(fixture.workId, {
      identity: 'AI身份',
      personality: '列性格',
      profile_mode: 'linked',
      source_character_id: entryId,
      profile_overrides: { identity: 'AI身份' },
      version: 2
    });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId } = await seedWriteback(
      fixture.workId, charId, taskId,
      [{ key: 'identity', before: '全局身份', after: 'AI身份' }],
      { appliedMode: 'overrides' }
    );

    // 切 detached：快照列 + 断开源（CHECK 要求 detached 时 source_character_id 为 null）
    const charRepo = fixture.dataSource.getRepository(CharacterEntity);
    const c = await charRepo.findOneByOrFail({ id: charId });
    c.profile_mode = 'detached';
    c.source_character_id = null;
    await charRepo.save(c);

    const originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = true;
    try {
      const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');
      expect(result.writebackStatus).toBe('reverted');
      expect(result.restoredValue).toBe('全局身份');
      expect(result.version).toBe(3);

      const character = await charRepo.findOneByOrFail({ id: charId });
      // 按 applied_mode='overrides' 走覆盖层：移除键；列保持快照值（不按当前模式写列）
      expect(character.profile_overrides).toEqual({});
      expect(character.identity).toBe('AI身份');
      expect(character.profile_mode).toBe('detached');
      expect(character.version).toBe(3);
    } finally {
      env.CHARACTER_PROFILE_LINKING = originalFlag;
    }
  });

  it('模式切换（detached→linked）：撤销仍按原路径恢复列值，不写覆盖', async () => {
    // detached 期间写回列；随后改为 linked（无源档案，合并回落现有列）
    const charId = await seedCharacter(fixture.workId, {
      identity: 'AI身份',
      personality: '坚韧',
      profile_mode: 'detached',
      version: 2
    });
    const taskId = await seedTask(fixture.workId, charId);
    const { writebackId } = await seedWriteback(
      fixture.workId, charId, taskId,
      [{ key: 'identity', before: '边城少年', after: 'AI身份' }],
      { appliedMode: 'detached' }
    );

    const charRepo = fixture.dataSource.getRepository(CharacterEntity);
    const c = await charRepo.findOneByOrFail({ id: charId });
    c.profile_mode = 'linked';
    await charRepo.save(c);

    const originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = true;
    try {
      const result = await service.revertField(fixture.authorId, fixture.workId, writebackId, 'identity');
      expect(result.writebackStatus).toBe('reverted');
      expect(result.restoredValue).toBe('边城少年');
      expect(result.version).toBe(3);

      const character = await charRepo.findOneByOrFail({ id: charId });
      // 按 applied_mode='detached' 恢复列；覆盖层保持不动（不按当前模式写覆盖）
      expect(character.identity).toBe('边城少年');
      expect(character.profile_overrides).toEqual({});
      expect(character.profile_mode).toBe('linked');
      expect(character.version).toBe(3);

      const resolved = await new CharacterProfileResolver(fixture.dataSource)
        .resolve(fixture.authorId, fixture.workId, [character]);
      expect(resolved.get(charId)?.merged.identity).toBe('边城少年');
    } finally {
      env.CHARACTER_PROFILE_LINKING = originalFlag;
    }
  });
});
