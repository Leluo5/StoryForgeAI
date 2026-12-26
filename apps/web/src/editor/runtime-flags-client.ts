import {
  runtimeFlagsEffectiveSchema,
  type RuntimeFlagWarning,
  type RuntimeFlagWarningCode,
  type RuntimeFlagsEffective
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';
import { setServerFeatureFlagSnapshot } from './feature-flags';

// ───────────────────────────── 运行态开关客户端（F1/F2） ─────────────────────────────
// 技术方案 v1.1 §3.3「前端下发」/ §5.2「读取失败回落」/ §9.3 F1-F2：
// - 应用启动时拉一次 GET /api/v1/runtime-flags/effective（作者上下文由会话决定），
//   把服务端生效值写入 feature-flags 的服务端快照层，读取优先级变成 服务端 > 本机 > 默认；
// - 拉取失败（未启用 404 / 网络错误）**不抛错、不阻塞渲染**：清空快照，回落本机 localStorage 与默认值；
// - 同一时刻只允许一次在途请求（single-flight），失败后可手动重试；
// - 本文件不改任何默认值，管理端写入 UI 不在本期范围（方案 §八）。

export const RUNTIME_FLAGS_EFFECTIVE_ENDPOINT = '/api/v1/runtime-flags/effective';

/** 半边开启的告警码（§5.1）：服务端/环境开而前端无入口，或反之 */
export const HALF_OPEN_WARNING_CODES: readonly RuntimeFlagWarningCode[] = [
  'ENV_ON_RUNTIME_OFF',
  'RUNTIME_ON_ENV_OFF',
  'NO_WEB_FLAG'
];

const HALF_OPEN_CODE_SET: ReadonlySet<string> = new Set(HALF_OPEN_WARNING_CODES);

export type RuntimeFlagsStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface RuntimeFlagsState {
  status: RuntimeFlagsStatus;
  /** webFlag → 服务端生效值（仅 dual 绑定；纯前端 flag 不在其中） */
  flags: Readonly<Record<string, boolean>>;
  /** envKey → 服务端生效值（仅 service-only 键；前端无同名 webFlag，供入口门控用） */
  serviceFlags: Readonly<Record<string, boolean>>;
  /** 服务端下发的 warnings[]（原样保留，展示时再筛） */
  warnings: readonly RuntimeFlagWarning[];
  error: string | null;
  loadedAt: number | null;
}

const INITIAL_STATE: RuntimeFlagsState = {
  status: 'idle',
  flags: {},
  serviceFlags: {},
  warnings: [],
  error: null,
  loadedAt: null
};

let state: RuntimeFlagsState = INITIAL_STATE;
let inflight: Promise<RuntimeFlagsState> | null = null;
const listeners = new Set<() => void>();

/** 当前快照（useSyncExternalStore 的 getSnapshot 要求返回稳定引用） */
export function getRuntimeFlagsState(): RuntimeFlagsState {
  return state;
}

export function subscribeRuntimeFlags(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(next: RuntimeFlagsState): RuntimeFlagsState {
  state = next;
  // 只有拿到服务端快照才覆盖读取优先级；其余状态一律清空，回落本机值与默认值
  setServerFeatureFlagSnapshot(next.status === 'ready' ? next.flags : null);
  for (const listener of listeners) listener();
  return state;
}

/** effective → webFlag 生效值；service-only / 未登记前端开关的项跳过 */
export function mapEffectiveWebFlags(effective: RuntimeFlagsEffective): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const item of effective.flags) {
    if (item.web_flag === null) continue;
    flags[item.web_flag] = item.effective_value;
  }
  return flags;
}

/** effective → envKey 生效值；仅取 service-only（无 webFlag）键，供前端入口门控（出口判据 2） */
export function mapServiceOnlyFlags(effective: RuntimeFlagsEffective): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const item of effective.flags) {
    if (item.web_flag !== null) continue;
    flags[item.flag_key] = item.effective_value;
  }
  return flags;
}

/** 读取 service-only 键的当前生效值（未加载 / 未登记一律视为关，符合默认关语义） */
export function readServiceOnlyFlag(envKey: string): boolean {
  return state.serviceFlags[envKey] ?? false;
}

/** 应用一次 effective 回包（同步、可测）；供启动拉取与调试注入共用 */
export function applyRuntimeFlagsEffective(effective: RuntimeFlagsEffective): RuntimeFlagsState {
  return publish({
    status: 'ready',
    flags: mapEffectiveWebFlags(effective),
    serviceFlags: mapServiceOnlyFlags(effective),
    warnings: effective.warnings,
    error: null,
    loadedAt: Date.now()
  });
}

function describeError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** 拉取服务端生效快照；任何失败都转成 error 状态并回落本机值，绝不抛错给调用方 */
export function fetchRuntimeFlags(): Promise<RuntimeFlagsState> {
  if (inflight) return inflight;
  const task = (async (): Promise<RuntimeFlagsState> => {
    if (state.status === 'idle') publish({ ...state, status: 'loading' });
    try {
      const effective = await apiRequest(RUNTIME_FLAGS_EFFECTIVE_ENDPOINT, runtimeFlagsEffectiveSchema);
      return applyRuntimeFlagsEffective(effective);
    } catch (cause) {
      // §5.2：前端拉取失败 → 回落 localStorage / 默认值，不阻塞渲染
      return publish({
        status: 'error',
        flags: {},
        serviceFlags: {},
        warnings: [],
        error: describeError(cause),
        loadedAt: null
      });
    } finally {
      inflight = null;
    }
  })();
  inflight = task;
  return task;
}

/** 只取「半边开启」告警（设置页与开发态提示用，避免把全部 warnings 铺成横幅） */
export function selectHalfOpenWarnings(warnings: readonly RuntimeFlagWarning[]): RuntimeFlagWarning[] {
  return warnings.filter((warning) => HALF_OPEN_CODE_SET.has(warning.code));
}

/** 开发态打印半边开启提示；生产构建与用例环境不输出 */
export function logHalfOpenWarnings(current: RuntimeFlagsState = state): void {
  if (!import.meta.env.DEV || import.meta.env.MODE === 'test') return;
  const halfOpen = selectHalfOpenWarnings(current.warnings);
  if (halfOpen.length === 0) return;
  console.warn(
    `[runtime-flags] 检测到 ${halfOpen.length} 项半边开启（服务端/前端只有一侧生效）：\n` +
      halfOpen.map((warning) => `- ${warning.flag_key ?? '全局'}：${warning.message}`).join('\n')
  );
}

/** 仅测试用：清空状态（不动订阅者），避免用例之间互相污染 */
export function resetRuntimeFlagsState(): void {
  inflight = null;
  publish(INITIAL_STATE);
}
