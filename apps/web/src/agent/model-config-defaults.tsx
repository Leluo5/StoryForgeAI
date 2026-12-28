import { useEffect, useState, type JSX } from 'react';
import type { ModelFunctionKey, Work } from '@storyforge/contracts';
import { ModelBindingSelect } from './model-binding-select';
import { ModelLegacyMigration } from './model-legacy-migration';
import { readServiceOnlyFlag } from '../editor/runtime-flags-client';
import { listWorks } from '../works/writing-client';
import './model-config-defaults.css';

// ───────────────────────────── 模型页「默认与覆盖」（模型配置中心 P2） ─────────────────────────────
// 门控：MODEL_CONFIG_CENTER（service-only 键）关闭时整个区块不渲染、零请求（§八 关闭时保持现有界面行为）。
// 层级：全局级 / 知识库库务（互不影响）为作者全局配置；功能级绑定需作品上下文，作品未选时仅给入口提示。
// 作品级默认模型入口在工作台设置提供（p2-work-settings），此处按作品配置功能级覆盖。

/** 内置功能键（作品内 AI 功能，非实例级）；agent / workflow 为实例级，在各自编辑页配置 */
const BUILT_IN_FUNCTION_KEYS: readonly ModelFunctionKey[] = [
  'chapter',
  'plot',
  'character',
  'character_map',
  'editor',
  'role_profile',
  'chat_room'
];

const FUNCTION_KEY_LABEL: Record<ModelFunctionKey, string> = {
  agent: 'Agent 实例',
  workflow: '工作流实例',
  chapter: '章节生成',
  plot: '剧情生成',
  character: '角色生成',
  character_map: '角色版图',
  editor: '正文编辑',
  role_profile: '角色画像',
  chat_room: 'AI 聊天室'
};

/**
 * 模型页「默认与覆盖」区块。
 * 未开启 MODEL_CONFIG_CENTER 时返回 null（保持现有界面行为）。
 */
export function ModelConfigDefaults(): JSX.Element | null {
  const enabled = readServiceOnlyFlag('MODEL_CONFIG_CENTER');
  const [works, setWorks] = useState<Work[]>([]);
  const [selectedWork, setSelectedWork] = useState('');

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void listWorks().then((items) => {
      if (cancelled) return;
      setWorks(items);
    }).catch(() => {
      setWorks([]);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <section className="model-config-defaults" aria-label="默认与覆盖">
      <h2 className="model-config-defaults__title">默认与覆盖</h2>
      <p className="model-config-defaults__hint">
        解析优先级：功能级新绑定 → 功能级旧配置 → 作品级 → 全局级 → 旧配置兜底。知识库库务走独立链，不读作品级与功能级。
      </p>

      <div className="model-config-defaults__grid">
        <ModelBindingSelect
          scope="global"
          label="全局默认模型"
          description="所有未显式配置的功能最终回落到这里"
          effectiveQuery={{}}
        />
        <ModelBindingSelect
          scope="knowledge_agent"
          label="知识库库务模型"
          description="库务 Agent 专用，不继承作品级与功能级"
          effectiveQuery={{ knowledge_agent: true }}
        />
      </div>

      <div className="model-config-defaults__work">
        <div className="model-config-defaults__work-head">
          <span className="model-config-defaults__work-title">按作品配置功能级覆盖</span>
          <select
            className="model-config-defaults__work-select"
            value={selectedWork}
            aria-label="选择作品"
            onChange={(event) => setSelectedWork(event.target.value)}
          >
            <option value="">选择作品…</option>
            {works.map((work) => (
              <option key={work.id} value={work.id}>{work.title}</option>
            ))}
          </select>
        </div>

        {selectedWork === '' ? (
          <p className="model-config-defaults__work-empty">选择作品后可为该作品的 AI 功能单独指定模型。</p>
        ) : (
          <div className="model-config-defaults__functions">
            {BUILT_IN_FUNCTION_KEYS.map((key) => (
              <ModelBindingSelect
                key={`${selectedWork}:${key}`}
                scope="function"
                function_key={key}
                work_id={selectedWork}
                label={FUNCTION_KEY_LABEL[key]}
                effectiveQuery={{ function_key: key, work_id: selectedWork }}
              />
            ))}
          </div>
        )}
      </div>

      <ModelLegacyMigration />
    </section>
  );
}
