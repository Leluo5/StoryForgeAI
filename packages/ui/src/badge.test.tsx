import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Badge } from './badge';

describe('Badge', () => {
  it('默认变体 default', () => {
    render(<Badge>新</Badge>);
    expect(screen.getByText('新')).toHaveClass('sf-badge', 'sf-badge--default');
  });

  it.each(['brand', 'success', 'warning', 'danger', 'accent'] as const)(
    '%s 变体映射类名',
    (variant) => {
      render(<Badge variant={variant}>标签</Badge>);
      expect(screen.getByText('标签')).toHaveClass(`sf-badge--${variant}`);
    },
  );

  it('渲染 title 提示', () => {
    render(<Badge title="提示信息">标签</Badge>);
    expect(screen.getByText('标签')).toHaveAttribute('title', '提示信息');
  });

  it('合并 className', () => {
    render(<Badge className="extra">标签</Badge>);
    expect(screen.getByText('标签')).toHaveClass('sf-badge', 'extra');
  });
});
