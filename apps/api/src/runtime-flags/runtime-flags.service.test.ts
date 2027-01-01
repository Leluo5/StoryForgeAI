import { HttpException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { env } from '../config/env';
import { RuntimeFlagsService } from './runtime-flags.service';

// 运行态开关服务集成测试（真实 PostgreSQL，技术方案 v1.0 §七「集成（真实 PG）」全部项）：
// ① global 覆盖 false→true、吊销回落 env；② TTL 过期自愈；③ reload <300ms 生效；
// ④ 并发 50 读 + 并发写不抛异常；⑤ 审计行数与变更数一致；⑥ ENABLED=false 不查库。

let fixture: WritingFixture;
let service: RuntimeFlagsService;
let originalEnabled: boolean;
let originalTtl: number;

const OWNER = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'owner' };

async function resetRuntimeFlags(dataSource: DataSource): Promise<void> {
  await dataSource.query('DELETE FROM runtime_flag_audits');
  await dataSource.query('DELETE FROM runtime_flags');
}

async function auditCount(dataSource: DataSource): Promise<number> {
  const rows = (await dataSource.query('SELECT count(*)::int AS total FROM runtime_flag_audits')) as { total: number }[];
  return rows[0]?.total ?? 0;
}

async function expectFailure(promise: Promise<unknown>, status: number, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    const http = error as HttpException;
    expect(http.getStatus()).toBe(status);
    expect(http.getResponse()).toMatchObject({ code });
    return;
  }
  throw new Error('预期抛出 HttpException，但调用成功');
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  await resetRuntimeFlags(fixture.dataSource);
  originalEnabled = env.RUNTIME_FLAGS_ENABLED;
  originalTtl = env.RUNTIME_FLAGS_TTL_MS;
  env.RUNTIME_FLAGS_ENABLED = true;
  env.RUNTIME_FLAGS_TTL_MS = 5000;
  service = new RuntimeFlagsService(fixture.dataSource);
});

afterEach(async () => {
  env.RUNTIME_FLAGS_ENABLED = originalEnabled;
  env.RUNTIME_FLAGS_TTL_MS = originalTtl;
  await destroyWritingFixture(fixture);
});

describe('RUNTIME_FLAGS_ENABLED=false（回归门槛）', () => {
  it('isEnabled 直接返回 env，getEffective 也完全不查库', async () => {
    env.RUNTIME_FLAGS_ENABLED = false;
    const stub = {
      query: () => {
        throw new Error('关闭态不应查询数据库');
      }
    } as unknown as DataSource;
    const disabled = new RuntimeFlagsService(stub);
    const original = env.PLOT_FORESHADOW;
    env.PLOT_FORESHADOW = false;
    try {
      expect(await disabled.isEnabled('PLOT_FORESHADOW')).toBe(false);
      env.PLOT_FORESHADOW = true;
      expect(await disabled.isEnabled('PLOT_FORESHADOW')).toBe(true);
      const effective = await disabled.getEffective(fixture.authorId);
      expect(effective.enabled).toBe(false);
      expect(effective.flags.find((flag) => flag.flag_key === 'PLOT_FORESHADOW')).toMatchObject({
        env_value: true,
        effective_value: true,
        scope: 'env',
        overridden: false
      });
      // 关闭态不产生任何运行态告警（测试环境 ANNOTATION_LAYER 默认开，会有一条敏感开关提醒；
      // 06 域新增的 service-only 能力键（COLLAB_AGENT / AI_WORKFLOW_RUN / ARKCLAW）测试环境默认开，
      // 会产生提示性 NO_WEB_FLAG 告警，属预期，不影响「不查库」语义）
      expect(
        effective.warnings.every((warning) => warning.code === 'SENSITIVE_ACTIVE' || warning.code === 'NO_WEB_FLAG')
      ).toBe(true);
    } finally {
      env.PLOT_FORESHADOW = original;
    }
  });
});

describe('覆盖 → 生效 → 吊销回落', () => {
  it('global 覆盖把 false 变 true，吊销后回到 env', async () => {
    const original = env.PLOT_FORESHADOW;
    env.PLOT_FORESHADOW = false;
    try {
      expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(false);
      const row = await service.upsert(
        {
          flag_key: 'PLOT_FORESHADOW',
          scope_type: 'global',
          scope_id: null,
          enabled: true,
          percent: null,
          reason: '灰度批次 1 全量开启'
        },
        OWNER
      );
      expect((await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId }))).toBe(true);

      const revoked = await service.revoke(row.id, '回滚到 env 默认', OWNER);
      expect(revoked.status).toBe('revoked');
      expect(revoked.revoked_at).not.toBeNull();
      expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(false);
      // 台账保留历史行（吊销不是删除）
      expect(await service.ledger()).toHaveLength(1);
    } finally {
      env.PLOT_FORESHADOW = original;
    }
  });

  it('同作用域再次 PUT 就地更新（台账一行、审计两行），不影响其它作者', async () => {
    const input = {
      flag_key: 'PLOT_FORESHADOW',
      scope_type: 'author' as const,
      scope_id: fixture.authorId,
      enabled: true,
      percent: null,
      reason: '作者级灰度'
    };
    await service.upsert(input, OWNER);
    await service.upsert({ ...input, enabled: false, reason: '作者级回滚' }, OWNER);
    const ledger = await service.ledger();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ enabled: false, status: 'active', reason: '作者级回滚' });
    expect(await auditCount(fixture.dataSource)).toBe(2);
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(false);
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.otherAuthorId })).toBe(
      env.PLOT_FORESHADOW
    );
  });

  it('work 覆盖只在指定作品生效，且优先于 author / global', async () => {
    const original = env.PLOT_FORESHADOW;
    env.PLOT_FORESHADOW = false;
    try {
      await service.upsert(
        {
          flag_key: 'PLOT_FORESHADOW',
          scope_type: 'author',
          scope_id: fixture.authorId,
          enabled: false,
          percent: null,
          reason: '作者维度关闭'
        },
        OWNER
      );
      await service.upsert(
        {
          flag_key: 'PLOT_FORESHADOW',
          scope_type: 'work',
          scope_id: fixture.workId,
          enabled: true,
          percent: null,
          reason: '试点作品开启'
        },
        OWNER
      );
      expect(
        await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId, workId: fixture.workId })
      ).toBe(true);
      expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(false);
      const effective = await service.getEffective(fixture.authorId);
      expect(effective.flags.find((flag) => flag.flag_key === 'PLOT_FORESHADOW')).toMatchObject({
        scope: 'author',
        effective_value: false,
        overridden: true
      });
    } finally {
      env.PLOT_FORESHADOW = original;
    }
  });
});

describe('缓存：TTL 自愈与 reload', () => {
  it('TTL 过期后自愈（不 reload 也能在 TTL 内读到新值）', async () => {
    env.RUNTIME_FLAGS_TTL_MS = 200;
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(env.PLOT_FORESHADOW);
    await service.upsert(
      {
        flag_key: 'PLOT_FORESHADOW',
        scope_type: 'global',
        scope_id: null,
        enabled: true,
        percent: null,
        reason: 'TTL 用例'
      },
      OWNER
    );
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(true);

    // 绕过服务直接改库：TTL 内仍是旧快照
    await fixture.dataSource.query(`UPDATE runtime_flags SET enabled = false`);
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(false);
  });

  it('reload 立即生效（<300ms）并让版本号递增', async () => {
    env.RUNTIME_FLAGS_TTL_MS = 60_000;
    await service.upsert(
      {
        flag_key: 'PLOT_FORESHADOW',
        scope_type: 'global',
        scope_id: null,
        enabled: true,
        percent: null,
        reason: 'reload 用例'
      },
      OWNER
    );
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(true);
    const before = (await service.getEffective(fixture.authorId)).version;

    await fixture.dataSource.query(`UPDATE runtime_flags SET enabled = false`);
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(true);

    const startedAt = Date.now();
    const reloaded = await service.reload(OWNER, 'reload 用例');
    const elapsed = Date.now() - startedAt;
    expect(reloaded.reloaded).toBe(true);
    expect(reloaded.version).toBeGreaterThan(before);
    expect(elapsed).toBeLessThan(300);
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(false);
  });

  it('force-env 后 isEnabled 回 env，直到进程重启', async () => {
    const original = env.PLOT_FORESHADOW;
    env.PLOT_FORESHADOW = false;
    try {
      await service.upsert(
        {
          flag_key: 'PLOT_FORESHADOW',
          scope_type: 'author',
          scope_id: fixture.authorId,
          enabled: true,
          percent: null,
          reason: 'force-env 用例'
        },
        OWNER
      );
      expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(true);
      const forced = await service.forceEnv(OWNER, '应急回合 env');
      expect(forced.forced_env).toBe(true);
      expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(false);
      const effective = await service.getEffective(fixture.authorId);
      expect(effective.forced_env).toBe(true);
      expect(effective.warnings.map((warning) => warning.code)).toContain('FORCED_ENV');
    } finally {
      env.PLOT_FORESHADOW = original;
    }
  });

  it('并发 50 读 + 并发写：无异常，读结果始终是布尔', async () => {
    await service.upsert(
      {
        flag_key: 'PLOT_FORESHADOW',
        scope_type: 'global',
        scope_id: null,
        enabled: true,
        percent: null,
        reason: '并发用例'
      },
      OWNER
    );
    const reads = Array.from({ length: 50 }, (_, index) =>
      service.isEnabled('PLOT_FORESHADOW', {
        authorId: index % 2 === 0 ? fixture.authorId : fixture.otherAuthorId,
        workId: index % 5 === 0 ? fixture.workId : undefined
      })
    );
    const writes = Promise.all([
      service.upsert(
        {
          flag_key: 'PLOT_TIMELINE',
          scope_type: 'author',
          scope_id: fixture.authorId,
          enabled: true,
          percent: 50,
          reason: '并发写入 A'
        },
        OWNER
      ),
      service.reload(OWNER, '并发 reload')
    ]);
    const results = await Promise.all([...reads, writes]);
    for (const result of results.slice(0, reads.length)) {
      expect(typeof result).toBe('boolean');
    }
    expect(await service.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId })).toBe(true);
  });
});

describe('审计完整性', () => {
  it('3 次变更 → 审计恰 3 行且字段齐全', async () => {
    const globalRow = await service.upsert(
      {
        flag_key: 'PLOT_FORESHADOW',
        scope_type: 'global',
        scope_id: null,
        enabled: true,
        percent: null,
        reason: '第一次创建'
      },
      OWNER
    );
    await service.upsert(
      {
        flag_key: 'PLOT_TIMELINE',
        scope_type: 'author',
        scope_id: fixture.authorId,
        enabled: true,
        percent: 30,
        reason: '第二次创建'
      },
      OWNER
    );
    await service.revoke(globalRow.id, '第三次吊销', OWNER);

    const audits = await service.audits({ limit: 50, offset: 0 });
    expect(audits.total).toBe(3);
    expect(audits.rows.map((row) => row.action)).toEqual(['revoke', 'create', 'create']);
    const revoke = audits.rows[0]!;
    expect(revoke).toMatchObject({
      flag_key: 'PLOT_FORESHADOW',
      action: 'revoke',
      scope_type: 'global',
      scope_id: null,
      enabled: true,
      percent: null,
      reason: '第三次吊销',
      actor_id: OWNER.id,
      actor_role: 'owner',
      source: 'api'
    });
    expect(revoke.created_at).toMatch(/Z$/);
    const percentRow = audits.rows.find((row) => row.flag_key === 'PLOT_TIMELINE');
    expect(percentRow).toMatchObject({ percent: 30, scope_type: 'author', scope_id: fixture.authorId });
  });

  it('reload 写审计；读失败回落不抛错', async () => {
    await service.reload(OWNER, '例行 reload');
    const audits = await service.audits({ flag_key: '*', limit: 50, offset: 0 });
    expect(audits.rows).toHaveLength(1);
    expect(audits.rows[0]).toMatchObject({ action: 'reload', flag_key: '*', reason: '例行 reload' });

    // 模拟 DB 不可用：重建失败 → 沿用旧快照 + 不抛错
    const broken = new RuntimeFlagsService({
      query: () => Promise.reject(new Error('connection refused'))
    } as unknown as DataSource);
    const enabled = await broken.isEnabled('PLOT_FORESHADOW', { authorId: fixture.authorId });
    expect(typeof enabled).toBe('boolean');
  });
});

describe('敏感开关策略（D3）', () => {
  const expiresAt = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

  it('禁 global、开启必须带到期、一次只开一个', async () => {
    await expectFailure(
      service.upsert(
        {
          flag_key: 'CHARACTER_MEMORY',
          scope_type: 'global',
          scope_id: null,
          enabled: true,
          percent: null,
          reason: '敏感 global 应被拒',
          expires_at: expiresAt()
        },
        OWNER
      ),
      422,
      'RUNTIME_FLAG_SENSITIVE_GLOBAL_FORBIDDEN'
    );

    await expectFailure(
      service.upsert(
        {
          flag_key: 'CHARACTER_MEMORY',
          scope_type: 'work',
          scope_id: fixture.workId,
          enabled: true,
          percent: null,
          reason: '缺到期时间'
        },
        OWNER
      ),
      422,
      'RUNTIME_FLAG_EXPIRY_REQUIRED'
    );

    await expectFailure(
      service.upsert(
        {
          flag_key: 'CHARACTER_MEMORY',
          scope_type: 'work',
          scope_id: fixture.workId,
          enabled: true,
          percent: null,
          reason: '到期超过 24h',
          expires_at: new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString()
        },
        OWNER
      ),
      422,
      'RUNTIME_FLAG_EXPIRY_TOO_LONG'
    );

    const first = await service.upsert(
      {
        flag_key: 'CHARACTER_MEMORY',
        scope_type: 'work',
        scope_id: fixture.workId,
        enabled: true,
        percent: null,
        reason: '真实调用观察',
        expires_at: expiresAt()
      },
      OWNER
    );
    expect(first.expires_at).not.toBeNull();

    await expectFailure(
      service.upsert(
        {
          flag_key: 'AI_SUBGRAPH_INJECTION',
          scope_type: 'author',
          scope_id: fixture.authorId,
          enabled: true,
          percent: null,
          reason: '第二个敏感开关',
          expires_at: expiresAt()
        },
        OWNER
      ),
      409,
      'RUNTIME_FLAG_SENSITIVE_CONFLICT'
    );

    // 应急关闭不强制到期
    const off = await service.upsert(
      {
        flag_key: 'AI_SUBGRAPH_INJECTION',
        scope_type: 'author',
        scope_id: fixture.authorId,
        enabled: false,
        percent: null,
        reason: '应急关闭敏感开关'
      },
      OWNER
    );
    expect(off.enabled).toBe(false);
  });
});

describe('运维指标：countWarningsForSystem（07 T5.1 collab.runtime_flag_warnings）', () => {
  it('关闭态不查库，与 getEffective 同值——只剩 env 派生的提示性告警，没有运行态告警', async () => {
    env.RUNTIME_FLAGS_ENABLED = false;
    const stub = {
      query: () => {
        throw new Error('关闭态不应查询数据库');
      }
    } as unknown as DataSource;
    const disabled = new RuntimeFlagsService(stub);
    const count = await disabled.countWarningsForSystem();
    const warnings = (await disabled.getEffective(fixture.authorId)).warnings;
    expect(count).toBe(warnings.length);
    // 半边开启 / 非法行 / force-env 依赖快照行或强制位，关闭态都不会出现；
    // 敏感开关（ANNOTATION_LAYER 等测试环境默认开）与 service-only 能力键的提示属预期，随 env 取值变化，不钉死条数
    expect(warnings.every((warning) => warning.code === 'SENSITIVE_ACTIVE' || warning.code === 'NO_WEB_FLAG')).toBe(true);
  });

  it('与 getEffective 同一构建口径：无覆盖时告警数相同；作者级覆盖不进系统视角，全局覆盖的半边开启才计数', async () => {
    const original = env.PLOT_FORESHADOW;
    env.PLOT_FORESHADOW = false;
    try {
      const baseline = await service.countWarningsForSystem();
      expect(baseline).toBe((await service.getEffective(fixture.authorId)).warnings.length);

      // 作者级覆盖：只对该作者产生 RUNTIME_ON_ENV_OFF；系统视角不带作者上下文，不计数
      await service.upsert(
        {
          flag_key: 'PLOT_FORESHADOW',
          scope_type: 'author',
          scope_id: fixture.authorId,
          enabled: true,
          percent: null,
          reason: '作者级灰度'
        },
        OWNER
      );
      expect(await service.countWarningsForSystem()).toBe(baseline);
      expect((await service.getEffective(fixture.authorId)).warnings.length).toBe(baseline + 1);

      // 全局覆盖：所有作者都看到半边开启，系统视角计数 +1
      await service.upsert(
        {
          flag_key: 'PLOT_FORESHADOW',
          scope_type: 'global',
          scope_id: null,
          enabled: true,
          percent: null,
          reason: '全局灰度'
        },
        OWNER
      );
      expect(await service.countWarningsForSystem()).toBe(baseline + 1);
      const warnings = (await service.getEffective(fixture.otherAuthorId)).warnings;
      expect(warnings.filter((warning) => warning.code === 'RUNTIME_ON_ENV_OFF')).toHaveLength(1);
    } finally {
      env.PLOT_FORESHADOW = original;
    }
  });

  it('force-env 后与 getEffective 一样只剩 FORCED_ENV 一条', async () => {
    await service.forceEnv(OWNER, '运维指标用例');
    const warnings = (await service.getEffective(fixture.authorId)).warnings;
    expect(warnings.map((warning) => warning.code)).toEqual(['FORCED_ENV']);
    expect(await service.countWarningsForSystem()).toBe(warnings.length);
  });
});
