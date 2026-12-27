import { type JSX } from 'react';
import { Modal } from '@storyforge/ui';
import { ModelBindingSelect } from '../agent/model-binding-select';

// ───────────────────────────── 作品级默认模型设置（模型配置中心 P2） ─────────────────────────────
// 挂载于作品库卡片 footer「模型设置」入口。作品级绑定走 work scope，
// effective 预览用 { work_id }（后端 resolveWork：作品级 → 全局级 → 旧配置，不经过功能级）。

export interface WorkModelSettingsDialogProps {
  workId: string;
  workTitle: string;
  onClose: () => void;
}

export function WorkModelSettingsDialog({
  workId,
  workTitle,
  onClose
}: WorkModelSettingsDialogProps): JSX.Element {
  return (
    <Modal open title={`模型设置 · ${workTitle}`} onClose={onClose}>
      <div className="work-model-settings" aria-label="作品模型设置">
        <ModelBindingSelect
          scope="work"
          work_id={workId}
          label="作品默认模型"
          description="该作品未单独配置功能时使用；未设置则继承全局默认"
          effectiveQuery={{ work_id: workId }}
        />
      </div>
    </Modal>
  );
}
