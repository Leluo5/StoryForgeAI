import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runtimeFlagsEffectiveSchema, type RuntimeFlagsEffective } from '@storyforge/contracts';
import { readFeatureFlag, type FlagStorage } from './feature-flags';
import {
  RUNTIME_FLAGS_EFFECTIVE_ENDPOINT,
  applyRuntimeFlagsEffective,
  fetchRuntimeFlags,
  getRuntimeFlagsState,
  mapEffectiveWebFlags,
  resetRuntimeFlagsState,
  selectHalfOpenWarnings,
  subscribeRuntimeFlags
} from './runtime-flags-client';

// F1/F2 用例（技术方案 v1.1 §三.3 / §五.2 / §九.3）：服务端生效值下发、半边开启告警筛选、
// 拉取失败回落本机值与默认值、single-flight。全部不依赖真实网络。

function storage(entries: Record<string, string>): FlagStorage {
  return { getItem: (key: string): string | null => (key in entries ? entries[key] ?? null : null) };
}

function effectiveFixture(): RuntimeFlagsEffective {
  return runtimeFlagsEffectiveSchema.parse({
    enabled: true,
    version: 3,
    generated_at: '2026-12-20T04:00:00.000Z',
    forced_env: false,
    flags: [
      {
        flag_key: 'PLOT_FORESHADOW',
        web_flag: 'plot.foreshadow',
        kind: 'dual',
        sensitive: false,
        env_value: false,
        effective_value: true,
        scope: 'author',
        expires_at: null,
        overridden: true
      },
      {
        flag_key: 'PLOT_TIMELINE',
        web_flag: 'plot.timeline',
        kind: 'dual',
        sensitive: false,
        env_value: false,
        effective_value: false,
        scope: 'env',
        expires_at: null,
        overridden: false
      },
      {
        flag_key: 'CHAPTER_NAV_AGGREGATE',
        web_flag: null,
        kind: 'service-only',
        sensitive: false,
        env_value: false,
        effective_value: true,
        scope: 'env',
        expires_at: null,
        overridden: false
      }
    ],
    warnings: [
      {
        code: 'RUNTIME_ON_ENV_OFF',
        flag_key: 'PLOT_FORESHADOW',
        message: 'PLOT_FORESHADOW：运行态覆盖已开但 env 默认关'
      },
      {
        code: 'NO_WEB_FLAG',
        flag_key: 'CHAPTER_NAV_AGGREGATE',
        message: 'CHAPTER_NAV_AGGREGATE：前端没有同名开关，开启后需确认入口可见性'
      },
      { code: 'SENSITIVE_ACTIVE', flag_key: 'ANNOTATION_LAYER', message: 'ANNOTATION_LAYER（敏感开关）处于开启状态' }
    ]
  }) as RuntimeFlagsEffective;
}

function okResponse(effective: RuntimeFlagsEffective) {
  return { ok: true, json: async () => ({ data: effective }) } as unknown as Response;
}

beforeEach(() => {
  resetRuntimeFlagsState();
});

afterEach(() => {
  resetRuntimeFlagsState();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('mapEffectiveWebFlags', () => {
  it('只取有 webFlag 的项（service-only 不下发前端）', () => {
    expect(mapEffectiveWebFlags(effectiveFixture())).toEqual({
      'plot.foreshadow': true,
      'plot.timeline': false
    });
  });
});

describe('applyRuntimeFlagsEffective', () => {
  it('把服务端生效值写入读取优先级，并保留 warnings', () => {
    const state = applyRuntimeFlagsEffective(effectiveFixture());

    expect(state.status).toBe('ready');
    expect(state.loadedAt).not.toBeNull();
    expect(state.warnings).toHaveLength(3);
    // 本机 localStorage 写 0，仍以服务端开启为准
    expect(readFeatureFlag('plot.foreshadow', storage({ 'plot.foreshadow': '0' }))).toBe(true);
    expect(readFeatureFlag('plot.timeline', storage({ 'plot.timeline': '1' }))).toBe(false);
    // 快照未下发的纯前端 flag 仍按本机值
    expect(readFeatureFlag('editor.aiMenu', storage({ 'editor.aiMenu': '1' }))).toBe(true);
  });

  it('通知订阅者（供设置页 useSyncExternalStore 重渲染）', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeRuntimeFlags(listener);

    applyRuntimeFlagsEffective(effectiveFixture());
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    applyRuntimeFlagsEffective(effectiveFixture());
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('selectHalfOpenWarnings', () => {
  it('只挑服务端/前端一侧生效的告警码', () => {
    const picked = selectHalfOpenWarnings(effectiveFixture().warnings).map((warning) => warning.code);
    expect(picked).toEqual(['RUNTIME_ON_ENV_OFF', 'NO_WEB_FLAG']);
  });
});

describe('fetchRuntimeFlags', () => {
  it('成功时写入服务端快照', async () => {
    const fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => okResponse(effectiveFixture()));
    vi.stubGlobal('fetch', fetchMock);

    const state = await fetchRuntimeFlags();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(RUNTIME_FLAGS_EFFECTIVE_ENDPOINT);
    expect(state.status).toBe('ready');
    expect(getRuntimeFlagsState().flags).toEqual({ 'plot.foreshadow': true, 'plot.timeline': false });
    expect(readFeatureFlag('plot.foreshadow', storage({}))).toBe(true);
  });

  it('拉取失败时回落本机 localStorage 与默认值，且不抛错', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));

    const state = await fetchRuntimeFlags();

    expect(state.status).toBe('error');
    expect(state.error).toBe('network down');
    // 回落：本机有值用本机值，没有则用默认值
    expect(readFeatureFlag('plot.foreshadow', storage({ 'plot.foreshadow': '1' }))).toBe(true);
    expect(readFeatureFlag('plot.foreshadow', storage({}))).toBe(false);
    expect(readFeatureFlag('editor.contextMenu', storage({}))).toBe(true);
  });

  it('端点未启用（404 RUNTIME_FLAGS_DISABLED）同样回落，不影响渲染', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      json: async () => ({
        error: { code: 'RUNTIME_FLAGS_DISABLED', message: '运行态开关未启用（RUNTIME_FLAGS_ENABLED=false）' },
        request_id: 'req-1'
      })
    } as unknown as Response)));

    const state = await fetchRuntimeFlags();

    expect(state.status).toBe('error');
    expect(state.warnings).toEqual([]);
    expect(readFeatureFlag('nav.search', storage({ 'nav.search': '1' }))).toBe(true);
  });

  it('成功后再失败会清空服务端快照（回落本机值）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okResponse(effectiveFixture())));
    await fetchRuntimeFlags();
    expect(readFeatureFlag('plot.foreshadow', storage({}))).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('timeout'); }));
    await fetchRuntimeFlags();

    expect(readFeatureFlag('plot.foreshadow', storage({}))).toBe(false);
    expect(readFeatureFlag('plot.foreshadow', storage({ 'plot.foreshadow': '1' }))).toBe(true);
  });

  it('并发调用共享同一次在途请求（single-flight）', async () => {
    let resolveFetch: ((value: Response) => void) | undefined;
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const fetchMock = vi.fn(() => pending);
    vi.stubGlobal('fetch', fetchMock);

    const first = fetchRuntimeFlags();
    const second = fetchRuntimeFlags();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch?.(okResponse(effectiveFixture()));
    const [left, right] = await Promise.all([first, second]);
    expect(left).toBe(right);
    expect(left.status).toBe('ready');
  });

  it('失败后允许重试，下一次成功即恢复服务端值', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect((await fetchRuntimeFlags()).status).toBe('error');

    vi.stubGlobal('fetch', vi.fn(async () => okResponse(effectiveFixture())));
    const retried = await fetchRuntimeFlags();

    expect(retried.status).toBe('ready');
    expect(readFeatureFlag('plot.foreshadow', storage({}))).toBe(true);
  });
});
