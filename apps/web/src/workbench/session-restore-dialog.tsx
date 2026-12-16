import { Button, Modal } from '@storyforge/ui';
import type { WorkbenchSession } from './session-restore';

// W19 T06 · 会话恢复确认（工作台强化设计 §五）
// 只恢复布局、面板宽度/开合、章节与滚动；不恢复未保存正文（正文恢复走 WAL）。
interface Props {
  session: WorkbenchSession;
  onRestore(): void;
  onDismiss(): void;
}

export function SessionRestoreDialog({ session, onRestore, onDismiss }: Props) {
  const savedAt = new Date(session.savedAt);
  const label = Number.isNaN(savedAt.getTime()) ? '上次会话' : savedAt.toLocaleString('zh-CN');
  return <Modal open onClose={onDismiss} title="恢复上次布局">
    <div className="session-restore">
      <p>检测到 {label} 的工作台布局。恢复只涉及面板与滚动位置，不会覆盖未保存正文。</p>
      <div className="session-restore__actions">
        <Button variant="ghost" size="sm" onClick={onDismiss}>不恢复</Button>
        <Button variant="primary" size="sm" onClick={onRestore}>恢复布局</Button>
      </div>
    </div>
  </Modal>;
}
