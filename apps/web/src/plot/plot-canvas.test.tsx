import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlotNode } from '@storyforge/contracts';
import { PlotCanvas } from './plot-canvas';

const now = new Date().toISOString();

function node(overrides: Partial<PlotNode> & Pick<PlotNode, 'id' | 'title'>): PlotNode {
  return {
    tree_id: '22222222-2222-4222-8222-222222222222', parent_id: null, sibling_order: 0, summary: null, content: '',
    attributes: {}, position: { x: 0, y: 0 }, group_id: null, origin: 'manual',
    created_at: now, updated_at: now, ...overrides
  };
}

function pointerEvent(type: string, x: number, y: number): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  return event;
}

describe('PlotCanvas 拖拽', () => {
  it('同一渲染帧内连续 pointerdown/move/up 仍提交新位置（防 handler 读到过期 drag 闭包）', () => {
    const onMove = vi.fn();
    render(
      <PlotCanvas
        nodes={[node({ id: 'n1', title: '开端', position: { x: 40, y: 60 } })]}
        links={[]}
        groups={[]}
        selectedNodeId={null}
        selectedLinkId={null}
        highlightIds={new Set()}
        zoom={1}
        pan={{ x: 0, y: 0 }}
        onSelectNode={vi.fn()}
        onSelectLink={vi.fn()}
        onDeleteNode={vi.fn()}
        onMove={onMove}
        onZoom={vi.fn()}
      />
    );

    const button = screen.getByRole('button', { name: /开端/ });
    act(() => {
      button.dispatchEvent(pointerEvent('pointerdown', 60, 70));
      button.dispatchEvent(pointerEvent('pointermove', 60, 170));
      button.dispatchEvent(pointerEvent('pointerup', 60, 170));
    });

    expect(onMove).toHaveBeenCalledWith([{ node_id: 'n1', x: 40, y: 160 }]);
  });
});
