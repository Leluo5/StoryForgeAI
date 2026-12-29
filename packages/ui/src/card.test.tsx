import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Card } from './card';

describe('Card', () => {
  it('默认渲染 body 内边距结构，无 header', () => {
    render(<Card>内容</Card>);
    expect(document.querySelector('.sf-card__body')).toHaveTextContent('内容');
    expect(document.querySelector('.sf-card__header')).toBeNull();
    expect(document.querySelector('.sf-card')).not.toHaveClass('sf-card--interactive');
  });

  it('interactive 时附加交互类', () => {
    render(<Card interactive>内容</Card>);
    expect(document.querySelector('.sf-card')).toHaveClass('sf-card--interactive');
  });

  it('header 渲染在 body 之上；padded=false 直接渲染内容', () => {
    render(
      <Card header={<span>标题</span>} padded={false}>
        内容
      </Card>,
    );
    const card = document.querySelector('.sf-card')!;
    expect(card.children[0]).toHaveClass('sf-card__header');
    expect(card.children[0]).toHaveTextContent('标题');
    expect(document.querySelector('.sf-card__body')).toBeNull();
    expect(card).toHaveTextContent('内容');
  });

  it('透传原生属性并合并 className', () => {
    render(
      <Card className="extra" data-testid="card" onClick={() => undefined}>
        内容
      </Card>,
    );
    expect(screen.getByTestId('card')).toHaveClass('sf-card', 'extra');
  });
});
