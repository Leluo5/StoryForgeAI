import type { JSX } from 'react';
import type {
  ChapterHook,
  ChapterHookSeverity,
  ChapterHookStatus,
  ChapterHookType
} from '@storyforge/contracts';

// M3c-6 T03 章末钩子前端共享展示常量（三入口共用：章节树徽标 / 编辑器面板 / 作品级视图）。
// 标签不来自契约（契约只定义枚举与中文语义，展示文案由前端维护，见 docs 设计 §3.2）。

/** 钩子类型中文名（设计 §3.2：信息差 / 危机 / 情感 / 反转 / 其他） */
export const HOOK_TYPE_LABEL: Record<ChapterHookType, string> = {
  info_gap: '信息差',
  crisis: '危机',
  emotion: '情感',
  twist: '反转',
  other: '其他'
};

/** 钩子状态中文名（设计 §3.2：计划中 / 已埋设 / 已回收 / 已放弃） */
export const HOOK_STATUS_LABEL: Record<ChapterHookStatus, string> = {
  planned: '计划中',
  planted: '已埋设',
  paid: '已回收',
  dropped: '已放弃'
};

/** 钩子类型缩写（徽标用，单字） */
export const HOOK_TYPE_ABBR: Record<ChapterHookType, string> = {
  info_gap: '信',
  crisis: '危',
  emotion: '情',
  twist: '转',
  other: '他'
};

/** 强度描述（设计 §3.2：弱 / 中 / 强） */
export function strengthLabel(strength: number): string {
  return strength === 1 ? '弱' : strength === 3 ? '强' : '中';
}

/** 体检严重度中文名 */
export const HOOK_SEVERITY_LABEL: Record<ChapterHookSeverity, string> = {
  error: '错误',
  warning: '警告',
  info: '提示'
};

/**
 * 单条钩子可操作的状态迁移（设计 §5.1 状态机，与 T02 service.assertTransition 保持一致）：
 *   planned → planted / dropped；planted → paid / dropped；paid / dropped → planted（需 confirm）。
 * 返回目标状态 + 是否需 confirm；非法返回 null。
 */
export function nextHookTransitions(hook: Pick<ChapterHook, 'status'>): Array<{
  status: ChapterHookStatus;
  confirm: boolean;
}> {
  switch (hook.status) {
    case 'planned':
      return [
        { status: 'planted', confirm: false },
        { status: 'dropped', confirm: false }
      ];
    case 'planted':
      return [
        { status: 'paid', confirm: false },
        { status: 'dropped', confirm: false }
      ];
    case 'paid':
    case 'dropped':
      return [{ status: 'planted', confirm: true }];
    default:
      return [];
  }
}

/** 徽标渲染：类型缩写 + 强度点（1–3 个）。无钩子返回 null（调用方决定是否隐藏）。 */
export function HookBadge({ hook }: { hook: ChapterHook }): JSX.Element {
  return (
    <span
      className="hook-badge"
      title={`${HOOK_TYPE_LABEL[hook.hook_type]} · ${strengthLabel(hook.strength)} · ${HOOK_STATUS_LABEL[hook.status]}`}
      data-hook-type={hook.hook_type}
      data-hook-status={hook.status}
    >
      <span className="hook-badge__abbr">{HOOK_TYPE_ABBR[hook.hook_type]}</span>
      <span className="hook-badge__dots" aria-hidden="true">
        {Array.from({ length: hook.strength }, (_, index) => (
          <span className="hook-badge__dot" key={index} />
        ))}
      </span>
    </span>
  );
}
