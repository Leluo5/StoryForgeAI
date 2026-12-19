import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PANEL,
  PANEL_LABELS,
  WORKBENCH_PANELS,
  isPanelKey,
  nextWorkbenchPanel,
  normalizePanelRequest,
  normalizeStoredPanel
} from './panel-model';

describe('W20 面板身份', () => {
  it('五个固定身份顺序固定，默认推荐', () => {
    expect(WORKBENCH_PANELS).toEqual(['recommend', 'role', 'ai', 'pending', 'knowledge']);
    expect(DEFAULT_PANEL).toBe('recommend');
    expect(PANEL_LABELS.pending).toBe('待处理');
  });

  it('panel=chapter 重定向到章节树：正文页签 + 默认面板', () => {
    expect(normalizePanelRequest('chapter', 'manuscript')).toEqual({
      panel: 'recommend', centerTab: 'manuscript', legacy: true
    });
  });

  it('panel=agent 收口到生成与创作工具页签；panel=plot 回中央剧情页签', () => {
    expect(normalizePanelRequest('agent', 'manuscript')).toEqual({ panel: 'ai', centerTab: 'tools', legacy: true });
    expect(normalizePanelRequest('plot', 'manuscript')).toEqual({ panel: 'recommend', centerTab: 'plot', legacy: true });
  });

  it('revision/version/comment/todo 合并到待处理并带分组', () => {
    expect(normalizePanelRequest('revision', 'manuscript').pendingGroup).toBe('revisions');
    expect(normalizePanelRequest('version', 'manuscript').pendingGroup).toBe('versions');
    expect(normalizePanelRequest('comment', 'manuscript').pendingGroup).toBe('comments');
    expect(normalizePanelRequest('todo', 'manuscript').pendingGroup).toBe('todos');
    for (const raw of ['revision', 'version', 'comment', 'todo']) {
      expect(normalizePanelRequest(raw, 'manuscript').panel).toBe('pending');
    }
  });

  it('新身份与辅助视图直接生效，不标记 legacy', () => {
    expect(normalizePanelRequest('knowledge', 'manuscript')).toEqual({
      panel: 'knowledge', centerTab: 'manuscript', legacy: false
    });
    expect(normalizePanelRequest('foreshadow', 'plot').panel).toBe('foreshadow');
    expect(isPanelKey('timeline')).toBe(true);
    // F6 聊天室作为辅助视图接入，标签与剧情工作区入口一致
    expect(isPanelKey('chatroom')).toBe(true);
    expect(PANEL_LABELS.chatroom).toBe('聊天室');
    expect(isPanelKey('agent')).toBe(false);
  });

  it('缺省按中央页签回落：roles → 角色，其余 → 推荐', () => {
    expect(normalizePanelRequest(null, 'roles').panel).toBe('role');
    expect(normalizePanelRequest(null, 'plot').panel).toBe('recommend');
    expect(normalizePanelRequest('', 'manuscript').panel).toBe('recommend');
    expect(normalizePanelRequest('unknown', 'manuscript')).toEqual({
      panel: 'recommend', centerTab: 'manuscript', legacy: true
    });
  });

  it('键盘循环只在五个身份间；辅助视图从边缘进入', () => {
    expect(nextWorkbenchPanel('recommend', 1)).toBe('role');
    expect(nextWorkbenchPanel('knowledge', 1)).toBe('recommend');
    expect(nextWorkbenchPanel('recommend', -1)).toBe('knowledge');
    expect(nextWorkbenchPanel('foreshadow', 1)).toBe('recommend');
  });

  it('持久化里的旧 id 归一化', () => {
    expect(normalizeStoredPanel('revision')).toBe('pending');
    expect(normalizeStoredPanel('chapter')).toBe('recommend');
    expect(normalizeStoredPanel('nonsense')).toBe('recommend');
    expect(normalizeStoredPanel('role')).toBe('role');
  });
});
