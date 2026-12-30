export interface SpinnerProps {
  /** 尺寸 */
  size?: 'sm' | 'md' | 'lg';
  /** 附加文案（可选，紧随加载圈） */
  label?: string;
  /** 装饰性：邻近已有 role="status" 文案时使用，加载圈渲染 aria-hidden 而非独立 status，避免读屏重复播报 */
  decorative?: boolean;
  className?: string;
}

const SIZE_CLASS: Record<NonNullable<SpinnerProps['size']>, string> = {
  sm: 'sf-spinner--sm',
  md: '',
  lg: 'sf-spinner--lg',
};

/**
 * 加载指示器。可选 label 文案；decorative 用于行内装饰场景（状态文案由邻近元素播报）。
 */
export function Spinner({ size = 'md', label, decorative = false, className }: SpinnerProps) {
  return (
    <span className={['sf-spinner-wrap', className ?? ''].filter(Boolean).join(' ')}>
      <span
        className={['sf-spinner', SIZE_CLASS[size]].filter(Boolean).join(' ')}
        {...(decorative
          ? { 'aria-hidden': true as const }
          : { role: 'status', 'aria-label': label ?? '加载中' })}
      />
      {label ? <span className="sf-spinner-label">{label}</span> : null}
    </span>
  );
}
