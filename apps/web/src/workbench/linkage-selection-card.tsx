import { useLinkage } from '../editor/linkage/use-linkage';

// M-Ed-4 T04：右栏联动订阅（最小消费端）。
// 真源：技术方案 §4.1 —— 左栏/右栏订阅联动事件，不直接互相调用；不改变编辑器焦点（D10）。
// 只读展示选区类型与截断文本，不做任何焦点操作、不发起请求；联动失败只记日志（总线侧已保证）。

/** 选区类型 → 中文标签（与联动类型一一对应） */
const KIND_LABELS = { paragraph: '段落', name: '人名', term: '设定词' } as const;

export function LinkageSelectionCard() {
  const { context, hasSelection } = useLinkage();
  if (!hasSelection || !context) return null;
  const label = KIND_LABELS[context.type];
  return (
    <div className="linkage-selection" aria-label="联动选区">
      <span className="linkage-selection__kind">选区类型：{label}</span>
      <span className="linkage-selection__text">{context.text}</span>
    </div>
  );
}
