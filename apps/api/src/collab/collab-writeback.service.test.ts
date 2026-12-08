import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { AgentEntity } from '../database/agent.entity';
import { CollabSettingEntity } from '../database/collab-setting.entity';
import { RoleProfileWritebackEntity } from '../database/role-profile-writeback.entity';
import { RoleProfileWritebackFieldEntity } from '../database/role-profile-writeback-field.entity';
import { AgentArchiveOutboxEntity } from '../database/agent-archive-outbox.entity';
import { AiTaskEntity } from '../database/ai-task.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { CollabWritebackService } from './collab-writeback.service';
import { env } from '../config/env';

// T14 写回服务单测：真实 DB fixture，直接 new 服务（不经 DI），在 dataSource.transaction 内调用端口。

let fixture: WritingFixture;
let service: CollabWritebackService;

beforeEach(async () => {
  vi.clearAllMocks();
  fixture = await createWritingFixture();
  service = new CollabWritebackService();
});

afterEach(() => destroyWritingFixture(fixture));

async function seedCharacter(
  workId: string,
  opts: Partial<Pick<CharacterEntity, 'identity' | 'personality' | 'experience'>> & {
    profile_mode?: 'detached' | 'linked';
    source_character_id?: string | null;
    profile_overrides?: Record<string, unknown>;
  } = {}
): Promise<string> {
  const repo = fixture.dataSource.getRepository(CharacterEntity);
  const c = await repo.save(repo.create({
    id: randomUUID(),
    work_id: workId,
    name: '林默',
    name_key: '林默',
    identity: opts.identity ?? '边城少年',
    personality: opts.personality ?? '坚韧',
    experience: opts.experience ?? '经历内容',
    status: 'active',
    // RA-0 双层模型：默认 detached（DB 列默认值同款），linked 用例显式传入
    profile_mode: opts.profile_mode ?? 'detached',
    source_character_id: opts.source_character_id ?? null,
    profile_overrides: opts.profile_overrides ?? {},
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

async function seedAgent(authorId: string, platform: 'flowise' | 'coze'): Promise<string> {
  const repo = fixture.dataSource.getRepository(AgentEntity);
  const a = await repo.save(repo.create({
    id: randomUUID(),
    author_id: authorId,
    name: '协同 Agent',
    platform,
    model_id: 'mock',
    model_config: {},
    status: 'active',
    is_default: false,
    platform_config: platform === 'flowise' ? { flowise_chatflow_id: 'cf-123' } : {}
  }));
  return a.id;
}

async function seedSettings(
  workId: string,
  charId: string,
  opts: { enabled?: boolean; whitelist?: string[] } = {}
): Promise<void> {
  const repo = fixture.dataSource.getRepository(CollabSettingEntity);
  const agentId = await seedAgent(fixture.authorId, 'flowise');
  await repo.save(repo.create({
    work_id: workId,
    test_character_id: charId,
    agent_id: agentId,
    whitelist_fields: opts.whitelist ?? ['identity', 'personality', 'experience'],
    enabled: opts.enabled ?? true
  }));
}

async function seedTask(workId: string, authorId: string, charId: string, channel: 'flowise' | 'coze'): Promise<string> {
  const repo = fixture.dataSource.getRepository(AiTaskEntity);
  const t = await repo.save(repo.create({
    id: randomUUID(),
    idempotency_key: randomUUID(),
    work_id: workId,
    chapter_id: null,
    scope: 'role_profile',
    channel,
    tool: 'role_profile',
    agent_id: null,
    input_summary: { character_id: charId, fields: ['identity', 'personality'], instruction: '补充角色' },
    base_version: 0,
    status: 'running',
    created_by: authorId
  }));
  return t.id;
}

function makeInput(charId: string, overrides: Partial<Parameters<CollabWritebackService['applyWriteback']>[1]> = {}) {
  return {
    taskId: randomUUID(),
    workId: fixture.workId,
    characterId: charId,
    channel: 'flowise' as const,
    appliedBy: fixture.authorId,
    fields: { identity: '边城少年·新', personality: '坚韧·新' },
    citations: [{ source_id: 'doc-1', title: '资料一', snippet: '摘录', score: 0.9 }],
    resultText: JSON.stringify({ fields: { identity: '边城少年·新', personality: '坚韧·新' } }),
    ...overrides
  };
}

async function apply(input: ReturnType<typeof makeInput>) {
  return fixture.dataSource.transaction((manager) => service.applyWriteback(manager, input));
}

describe('CollabWritebackService (T14 写回事务)', () => {
  it('完整写回：锁角色→更新字段+版本→写回单+字段行+outbox', async () => {
    const charId = await seedCharacter(fixture.workId);
    await seedSettings(fixture.workId, charId);
    const taskId = await seedTask(fixture.workId, fixture.authorId, charId, 'flowise');
    const input = makeInput(charId, { taskId });

    const result = await apply(input);

    // 角色已更新 + version+1
    const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
    expect(character.identity).toBe('边城少年·新');
    expect(character.personality).toBe('坚韧·新');
    expect(character.version).toBe(2);

    // 写回单
    const writeback = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).findOneByOrFail({ task_id: input.taskId });
    expect(writeback.status).toBe('applied');
    expect(writeback.applied_version).toBe(2);
    expect(writeback.channel).toBe('flowise');
    expect(result.writebackId).toBe(writeback.id);
    expect(result.appliedVersion).toBe(2);

    // 字段行：before_value 为原值，after_value 为新值，status applied
    const fieldRows = await fixture.dataSource.getRepository(RoleProfileWritebackFieldEntity).find({ where: { writeback_id: writeback.id } });
    expect(fieldRows).toHaveLength(2);
    const byKey = Object.fromEntries(fieldRows.map((r) => [r.field_key, r]));
    expect(byKey['identity']!.before_value).toBe('边城少年');
    expect(byKey['identity']!.after_value).toBe('边城少年·新');
    expect(byKey['personality']!.before_value).toBe('坚韧');
    expect(byKey['personality']!.after_value).toBe('坚韧·新');

    // outbox：pending，payload 含结果/引用/通道，不含凭据
    const outbox = await fixture.dataSource.getRepository(AgentArchiveOutboxEntity).findOneByOrFail({ task_id: input.taskId });
    expect(outbox.status).toBe('pending');
    expect(outbox.attempts).toBe(0);
    expect(outbox.payload.channel).toBe('flowise');
    expect(outbox.payload.result_text).toBe(input.resultText);
    expect(outbox.payload.citations).toHaveLength(1);
    expect(outbox.payload.applied_version).toBe(2);
  });

  it('重复写回（同 task_id）幂等：不新增行，返回既有写回单', async () => {
    const charId = await seedCharacter(fixture.workId);
    await seedSettings(fixture.workId, charId);
    const taskId = await seedTask(fixture.workId, fixture.authorId, charId, 'flowise');
    const input = makeInput(charId, { taskId });

    const first = await apply(input);
    // 第二次：修改字段值，但应被幂等拦截
    const second = await apply({ ...input, fields: { identity: '改后', personality: '改后' } });

    expect(second.writebackId).toBe(first.writebackId);
    expect(second.appliedVersion).toBe(first.appliedVersion);

    const count = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).count({ where: { task_id: input.taskId } });
    expect(count).toBe(1);
    // 角色不被二次覆盖
    const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
    expect(character.identity).toBe('边城少年·新');
  });

  it('配置禁用 → COLLAB_DISABLED，角色不变', async () => {
    const charId = await seedCharacter(fixture.workId);
    await seedSettings(fixture.workId, charId, { enabled: false });
    await expect(apply(makeInput(charId))).rejects.toMatchObject({ code: 'COLLAB_DISABLED' });
    const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
    expect(character.identity).toBe('边城少年');
  });

  it('字段不在白名单 → COLLAB_FIELD_NOT_ALLOWED，不产生部分写回', async () => {
    const charId = await seedCharacter(fixture.workId);
    await seedSettings(fixture.workId, charId, { whitelist: ['identity', 'personality'] });
    await expect(apply(makeInput(charId, { fields: { identity: 'x', experience: 'y' } }))).rejects.toMatchObject({ code: 'COLLAB_FIELD_NOT_ALLOWED' });
    // 无写回单/outbox，角色不变
    const wbCount = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).count();
    expect(wbCount).toBe(0);
    const obCount = await fixture.dataSource.getRepository(AgentArchiveOutboxEntity).count();
    expect(obCount).toBe(0);
    const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
    expect(character.identity).toBe('边城少年');
  });

  it('角色不再配置测试角色 → COLLAB_TEST_ROLE_MISMATCH', async () => {
    const charId = await seedCharacter(fixture.workId);
    const otherCharId = await seedCharacter(fixture.workId);
    await seedSettings(fixture.workId, charId);
    await expect(apply(makeInput(otherCharId))).rejects.toMatchObject({ code: 'COLLAB_TEST_ROLE_MISMATCH' });
    const other = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: otherCharId });
    expect(other.identity).toBe('边城少年');
  });
});

describe('CollabWritebackService (RA-0 F11 profile_mode 分流)', () => {
  it('linked：写 profile_overrides 不写现有列，before_value 取合并有效值，applied_mode=overrides', async () => {
    const entryId = await createGlobalEntry({
      identity: '全局身份',
      personality: ['冷静', '谨慎'],
      background: '全局背景设定'
    });
    const charId = await seedCharacter(fixture.workId, {
      identity: '列身份',
      personality: '列性格',
      experience: '列经历',
      profile_mode: 'linked',
      source_character_id: entryId
    });
    await seedSettings(fixture.workId, charId);
    const taskId = await seedTask(fixture.workId, fixture.authorId, charId, 'flowise');
    const input = makeInput(charId, { taskId, fields: { identity: 'AI身份', personality: 'AI性格' } });

    const originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = true;
    try {
      const result = await apply(input);

      const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
      // 现有列不变（禁止双写）
      expect(character.identity).toBe('列身份');
      expect(character.personality).toBe('列性格');
      expect(character.experience).toBe('列经历');
      // 只写覆盖层 + version+1
      expect(character.profile_overrides).toEqual({ identity: 'AI身份', personality: 'AI性格' });
      expect(character.version).toBe(2);
      expect(result.appliedVersion).toBe(2);

      // 写回单固化写入路径
      const writeback = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).findOneByOrFail({ task_id: input.taskId });
      expect(writeback.applied_mode).toBe('overrides');
      expect(writeback.applied_version).toBe(2);

      // before_value = 更新前合并有效值（覆盖 > 全局 > 现有列）
      const fieldRows = await fixture.dataSource.getRepository(RoleProfileWritebackFieldEntity).find({ where: { writeback_id: writeback.id } });
      expect(fieldRows).toHaveLength(2);
      const byKey = Object.fromEntries(fieldRows.map((r) => [r.field_key, r]));
      expect(byKey['identity']!.before_value).toBe('全局身份');
      expect(byKey['identity']!.after_value).toBe('AI身份');
      expect(byKey['personality']!.before_value).toBe('冷静、谨慎');
      expect(byKey['personality']!.after_value).toBe('AI性格');

      // outbox 照常
      const outbox = await fixture.dataSource.getRepository(AgentArchiveOutboxEntity).findOneByOrFail({ task_id: input.taskId });
      expect(outbox.status).toBe('pending');
    } finally {
      env.CHARACTER_PROFILE_LINKING = originalFlag;
    }
  });

  it('detached：写现有列、覆盖层不动、applied_mode=detached（开关开启也不改变分流）', async () => {
    const charId = await seedCharacter(fixture.workId, { identity: '边城少年' });
    await seedSettings(fixture.workId, charId);
    const taskId = await seedTask(fixture.workId, fixture.authorId, charId, 'flowise');
    const input = makeInput(charId, { taskId });

    const originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = true;
    try {
      await apply(input);

      const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
      expect(character.identity).toBe('边城少年·新');
      expect(character.personality).toBe('坚韧·新');
      expect(character.profile_overrides).toEqual({});
      expect(character.version).toBe(2);

      const writeback = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).findOneByOrFail({ task_id: input.taskId });
      expect(writeback.applied_mode).toBe('detached');

      const fieldRows = await fixture.dataSource.getRepository(RoleProfileWritebackFieldEntity).find({ where: { writeback_id: writeback.id } });
      const byKey = Object.fromEntries(fieldRows.map((r) => [r.field_key, r]));
      expect(byKey['identity']!.before_value).toBe('边城少年');
    } finally {
      env.CHARACTER_PROFILE_LINKING = originalFlag;
    }
  });

  it('开关关闭时 linked 仍按 profile_mode 分流写覆盖（before_value 回退列值）', async () => {
    const charId = await seedCharacter(fixture.workId, {
      identity: '列身份',
      personality: '列性格',
      profile_mode: 'linked',
      source_character_id: null
    });
    await seedSettings(fixture.workId, charId);
    const taskId = await seedTask(fixture.workId, fixture.authorId, charId, 'flowise');
    const input = makeInput(charId, { taskId, fields: { identity: 'AI身份' } });

    const originalFlag = env.CHARACTER_PROFILE_LINKING;
    env.CHARACTER_PROFILE_LINKING = false;
    try {
      await apply(input);

      // 分流只看 profile_mode：读取层开关不影响写入目标
      const character = await fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: charId });
      expect(character.identity).toBe('列身份');
      expect(character.profile_overrides).toEqual({ identity: 'AI身份' });
      expect(character.version).toBe(2);

      const writeback = await fixture.dataSource.getRepository(RoleProfileWritebackEntity).findOneByOrFail({ task_id: input.taskId });
      expect(writeback.applied_mode).toBe('overrides');

      // 开关关闭 → resolver 返回空 Map → before_value 回退列值
      const fieldRows = await fixture.dataSource.getRepository(RoleProfileWritebackFieldEntity).find({ where: { writeback_id: writeback.id } });
      expect(fieldRows).toHaveLength(1);
      expect(fieldRows[0]!.before_value).toBe('列身份');
    } finally {
      env.CHARACTER_PROFILE_LINKING = originalFlag;
    }
  });
});
