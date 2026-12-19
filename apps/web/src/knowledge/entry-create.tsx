// ============================================================================
// M3c-3 知识库 · 粘贴录入表单（T32）
// 依据：docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §6.4
//
// 职责：手动粘贴录入（标题 + 正文 + 类型 + 标签）。前端校验：
//       标题必填 ≤200、正文必填 ≤20000、标签 ≤20 个且每个 ≤40 字符。
//       提交走 knowledgeClient.createEntry（同步建条目 + 入队结构化）。
//       409 KNOWLEDGE_ENTRY_DUPLICATE 由 knowledgeErrorMessage 映射为友好提示。
//
// R13（11 类扩展 · 判定确认框）：typeValue='auto' 时，提交前先调 detect-type
//       预览（规则链路置信度映射 0.9/0.6/0.3）。三段分流：
//         · ≥0.75        → 直接以 auto 创建（高置信，无确认）
//         · 0.5~0.75     → 弹确认框（展示推荐类型 + 判定理由）；接受→auto，
//                          改判→以推荐类型 entry_type 创建（manual 来源）
//         · <0.5         → 低置信，不强推，展开类型选择器让用户手选（manual）
//       改判/手选均走 createEntry 的 entry_type 分支（manual 来源），详情页
//       改类型（PATCH）才落 user_override（见 R08 后端）。
// ============================================================================

import { useState } from 'react';
import { Button, Input, Textarea, Modal } from '@storyforge/ui';
import type { KnowledgeEntryCreateRequest, KnowledgeScope } from '@storyforge/contracts';
import { knowledgeTypeLabel } from '@storyforge/contracts';
import { knowledgeErrorMessage } from './knowledge-state';
import { knowledgeClient } from './knowledge-client';
import { TypeSelector, type KnowledgeTypeValue } from './type-selector';
import { useFeatureSettingNumber } from '../settings/feature-settings-context';

const TITLE_MAX = 200;
/** 知识录入正文上限：注册表 writing.entry_text_max 的默认值，作者覆盖优先 */
const TEXT_MAX = 20_000;
const TAG_MAX = 20;
const TAG_NAME_MAX = 40;

// R13 三段阈值（与 R08 后端一致：≥0.75 auto、0.5~0.75 确认、<0.5 手选）
const CONFIDENCE_AUTO_MIN = 0.75;
const CONFIDENCE_CONFIRM_MIN = 0.5;

interface Props {
  /** 当前库作用域 */
  scope: KnowledgeScope;
  /** 作品库时必须传入 workId */
  workId?: string;
  /** 创建成功后回调（返回新条目 id 供上层选中） */
  onCreated?: (entryId: string) => void;
  /** 提交失败回调（用于上层统一展示） */
  onError?: (message: string) => void;
}

/** 标签输入解析：逗号 / 顿号 / 换行分隔，去空白去重 */
export function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，、\n]/)) {
    const tag = part.trim();
    if (!tag) continue;
    const key = tag.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

/** 粘贴录入表单（M3c-3 T32，R13 判定确认框）。 */
export function EntryCreate({ scope, workId, onCreated, onError }: Props) {
  // W28 P1：正文字数上限读运行时生效值（作者覆盖优先，未覆盖用注册表默认 20000 字）
  const textMax = useFeatureSettingNumber('writing.entry_text_max', TEXT_MAX);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [typeValue, setTypeValue] = useState<KnowledgeTypeValue>('auto');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // R13 确认框态：非 null 表示命中 0.5~0.75 中置信区间，等待用户接受/改判
  const [confirm, setConfirm] = useState<{
    recommendedType: string;
    confidence: number;
    reasons: string[];
  } | null>(null);
  // R13 低置信提示：非 null 时强制展开类型选择器让用户手选
  const [lowConfidenceHint, setLowConfidenceHint] = useState<string | null>(null);

  const titleError = title.length > TITLE_MAX ? `标题不能超过 ${TITLE_MAX} 字` : undefined;
  const textError = text.length > textMax ? `正文不能超过 ${textMax} 字` : undefined;
  const tags = parseTags(tagsRaw);
  const tagsError = tags.length > TAG_MAX ? `标签不能超过 ${TAG_MAX} 个` : undefined;
  const tagTooLong = tags.some((t) => t.length > TAG_NAME_MAX) ? `单个标签不能超过 ${TAG_NAME_MAX} 字` : undefined;

  const canSubmit = title.trim().length > 0 && text.trim().length > 0 && !titleError && !textError && !tagsError && !tagTooLong && !submitting;

  const buildPayload = (entryType: KnowledgeTypeValue): KnowledgeEntryCreateRequest => ({
    scope,
    text,
    ...(workId ? { work_id: workId } : {}),
    ...(title.trim() ? { title: title.trim() } : {}),
    ...(entryType !== 'auto' ? { entry_type: entryType } : {}),
    ...(tags.length > 0 ? { tags } : {})
  });

  const resetForm = (): void => {
    setTitle('');
    setText('');
    setTagsRaw('');
    setTypeValue('auto');
    setConfirm(null);
    setLowConfidenceHint(null);
  };

  /** 以指定类型实际创建（auto 或手选/改判后的具体类型） */
  const createWith = async (entryType: KnowledgeTypeValue): Promise<void> => {
    const detail = await knowledgeClient.createEntry(buildPayload(entryType));
    resetForm();
    onCreated?.(detail.id);
  };

  /** 提交入口：auto 时先做检测预览，命中中置信/低置信进入对应 UI，否则直接创建 */
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    setLowConfidenceHint(null);

    try {
      if (typeValue === 'auto') {
        const detection = await knowledgeClient.detectType({ raw_content: text });
        const confidence = detection.confidence;
        if (confidence >= CONFIDENCE_AUTO_MIN) {
          // 高置信：直接以 auto 创建
          await createWith('auto');
          return;
        }
        if (confidence >= CONFIDENCE_CONFIRM_MIN) {
          // 中置信：弹确认框，等待用户接受/改判（不自动创建）
          setConfirm({
            recommendedType: detection.type,
            confidence,
            reasons: detection.reasons
          });
          return;
        }
        // 低置信：不强推，提示用户手选
        setLowConfidenceHint('自动判定置信度较低，请手动选择素材类型。');
        setTypeValue('auto');
        return;
      }
      // 用户已手选类型：直接以该类型创建（manual 来源）
      await createWith(typeValue);
    } catch (cause) {
      const message = knowledgeErrorMessage(cause);
      setError(message);
      onError?.(message);
    } finally {
      setSubmitting(false);
    }
  };

  /** 确认框·接受：以 auto 创建（后端 LLM 判定落 auto） */
  const handleConfirmAccept = async (): Promise<void> => {
    setConfirm(null);
    setSubmitting(true);
    setError(null);
    try {
      await createWith('auto');
    } catch (cause) {
      const message = knowledgeErrorMessage(cause);
      setError(message);
      onError?.(message);
    } finally {
      setSubmitting(false);
    }
  };

  /** 确认框·改判：以推荐类型创建（manual 来源） */
  const handleConfirmOverride = async (): Promise<void> => {
    if (!confirm) return;
    const entryType = confirm.recommendedType as KnowledgeTypeValue;
    setConfirm(null);
    setSubmitting(true);
    setError(null);
    try {
      await createWith(entryType);
    } catch (cause) {
      const message = knowledgeErrorMessage(cause);
      setError(message);
      onError?.(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="entry-create" onSubmit={handleSubmit} noValidate>
      <div className="entry-create__fields">
        <Input
          label="标题"
          placeholder="素材标题"
          value={title}
          maxLength={TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          {...(titleError ? { error: titleError } : {})}
        />
        <Textarea
          label="正文"
          placeholder="粘贴或输入素材正文…"
          value={text}
          maxLength={textMax}
          rows={8}
          onChange={(e) => setText(e.target.value)}
          {...(textError ? { error: textError } : {})}
        />
        <div className="entry-create__counter" aria-live="polite">
          {text.length.toLocaleString()} / {textMax.toLocaleString()} 字
        </div>
        <TypeSelector value={typeValue} onChange={setTypeValue} disabled={submitting} />
        {lowConfidenceHint && (
          <p className="entry-create__hint" role="alert">{lowConfidenceHint}</p>
        )}
        <Input
          label="标签（可选，逗号分隔）"
          placeholder="世界观, 人物"
          value={tagsRaw}
          onChange={(e) => setTagsRaw(e.target.value)}
          {...(tagsError ? { error: tagsError } : tagTooLong ? { error: tagTooLong } : {})}
        />
      </div>
      {error && (
        <p className="entry-create__error" role="alert">{error}</p>
      )}
      <div className="entry-create__actions">
        <Button type="submit" variant="primary" disabled={!canSubmit}>
          {submitting ? '录入中…' : '录入素材'}
        </Button>
      </div>

      {confirm && (
        <Modal open onClose={() => setConfirm(null)} title="自动判定待确认">
          <div className="entry-create__confirm">
            <p className="entry-create__confirm-recommend">
              自动判定为「{knowledgeTypeLabel(confirm.recommendedType)}」，置信度 {Math.round(confirm.confidence * 100)}%。
            </p>
            {confirm.reasons.length > 0 && (
              <ul className="entry-create__confirm-reasons">
                {confirm.reasons.map((reason, i) => <li key={i}>{reason}</li>)}
              </ul>
            )}
            <p className="entry-create__confirm-tip">接受将按自动判定录入；若判定有误可改判为推荐类型。</p>
          </div>
          <div className="entry-create__actions">
            <Button variant="primary" disabled={submitting} onClick={handleConfirmAccept}>
              {submitting ? '录入中…' : '接受'}
            </Button>
            <Button variant="secondary" disabled={submitting} onClick={handleConfirmOverride}>
              改判为推荐类型
            </Button>
          </div>
        </Modal>
      )}
    </form>
  );
}
