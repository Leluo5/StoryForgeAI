// ============================================================================
// M3c-3 知识库 · 类型选择器（T32 → R11 扩展 11 类分组）
// 依据：docs/04-功能交付档案/M3c-3-知识库/06-设计更新-11类扩展与判定重构.md §6.4
//
// 职责：选择条目类型，「自动」+ 11 类（核心 5 类 / 扩展 6 类按 P0→P2 分组）。
//       枚举与中文标签来源 contracts（KNOWLEDGE_TYPE_GROUPS / KNOWLEDGE_TYPE_LABELS），
//       组件内不硬编码中文映射；创建、改判、筛选三处入口共用同一分组定义。
// ============================================================================

import {
  KNOWLEDGE_TYPE_GROUPS,
  knowledgeTypeLabel,
  type KnowledgeEntryType,
  type KnowledgeTypeGroup
} from '@storyforge/contracts';

/** 选择器值：'auto' 表示交由服务端自动推断，其余为 11 类显式类型 */
export type KnowledgeTypeValue = KnowledgeEntryType | 'auto';

export interface TypeOption {
  value: KnowledgeTypeValue;
  label: string;
}

export const KNOWLEDGE_TYPE_OPTIONS: TypeOption[] = [
  { value: 'auto', label: '自动' },
  ...(KNOWLEDGE_TYPE_GROUPS as readonly KnowledgeTypeGroup[]).flatMap((group) =>
    group.types.map((type) => ({ value: type, label: knowledgeTypeLabel(type) }))
  )
];

interface Props {
  value: KnowledgeTypeValue;
  onChange: (value: KnowledgeTypeValue) => void;
  /** 禁用全部选项（提交中 / 无作品上下文） */
  disabled?: boolean;
  label?: string;
}

/** 类型选择器：`role="radiogroup"` + `aria-checked`，按钮组语义，键盘 Tab 可聚焦。
 *  R11：自动选项 + 核心 5 类 / 扩展 6 类分组渲染（分组标题来自 contracts）。 */
export function TypeSelector({ value, onChange, disabled = false, label = '条目类型' }: Props) {
  const groups = KNOWLEDGE_TYPE_GROUPS as readonly KnowledgeTypeGroup[];
  return (
    <div className="type-selector" role="radiogroup" aria-label={label}>
      <button
        type="button"
        role="radio"
        aria-checked={value === 'auto'}
        className={['type-selector__option', value === 'auto' ? 'is-selected' : ''].filter(Boolean).join(' ')}
        disabled={disabled}
        onClick={() => onChange('auto')}
      >
        {KNOWLEDGE_TYPE_OPTIONS[0]?.label ?? '自动'}
      </button>
      {groups.map((group, groupIndex) => (
        <div key={`${group.title}-${group.priority ?? groupIndex}`} className="type-selector__group">
          <span className="type-selector__group-title">
            {group.title}
            {group.priority ? ` · ${group.priority}` : ''}
          </span>
          <div className="type-selector__group-options">
            {group.types.map((type) => {
              const selected = value === type;
              return (
                <button
                  key={type}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={['type-selector__option', selected ? 'is-selected' : ''].filter(Boolean).join(' ')}
                  disabled={disabled}
                  onClick={() => onChange(type)}
                >
                  {knowledgeTypeLabel(type)}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
