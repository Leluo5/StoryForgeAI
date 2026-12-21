// ============================================================================
// RA-4 T05 流程 A · 小说快照角色「提升为档案」前端入口
// 依据：docs/01-产品与设计/角色档案-卷R2-提升与弧光.md#part-r2-promote
//
// 职责：在小说条目的「角色」结构化块内，为未建档角色提供「提升为档案」：
//   - 点击后调既有预览接口（confirm=false），展示将创建的字段、缺失项与重名候选；
//   - 确认后调提交接口（confirm=true），沿用契约的 create / link_existing / merge；
//   - 幂等回放（created=false）提示「已建档、未重复创建」，失败走统一错误文案；
//   - 已建档（快照带 linked_character_id）的角色不显示提升入口。
// 边界：不新增路由与接口，不扩契约（标签携带细则不在本期）。
// ============================================================================

import { useCallback, useEffect, useMemo, useState, type JSX } from 'react';
import { Button, Spinner } from '@storyforge/ui';
import type {
  CharacterPromotionMode,
  PromoteNovelCharacterInput,
  PromoteNovelCharacterPreview,
  PromotionMissingField
} from '@storyforge/contracts';
import { knowledgeClient, type KnowledgeClient } from './knowledge-client';
import { knowledgeErrorMessage } from './knowledge-state';
import './novel-character-promote.css';

/** 小说快照角色行（快照 JSON 防御式归一后的视图模型） */
export interface NovelCharacterRow {
  /** 原始快照数组下标：预览/提交按 character_index 定位，不能因过滤而漂移 */
  index: number;
  name: string;
  description: string;
  relationships: string[];
  linkedCharacterId?: string;
  promotedAt?: string;
}

type PromoteClient = Pick<KnowledgeClient, 'promoteNovelCharacter'>;

function asText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** 把 novel.structured.characters 的原始 JSON 归一为可渲染行，缺失字段不抛错 */
export function toNovelCharacterRows(value: unknown): NovelCharacterRow[] {
  if (!Array.isArray(value)) return [];
  const rows: NovelCharacterRow[] = [];
  value.forEach((item, index) => {
    if (item === null || typeof item !== 'object') return;
    const record = item as Record<string, unknown>;
    const relationships = Array.isArray(record.relationships)
      ? record.relationships.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
      : [];
    const linkedCharacterId = asText(record.linked_character_id);
    const promotedAt = asText(record.promoted_at);
    rows.push({
      index,
      name: asText(record.name) || '（未命名）',
      description: asText(record.description),
      relationships,
      ...(linkedCharacterId ? { linkedCharacterId } : {}),
      ...(promotedAt ? { promotedAt } : {})
    });
  });
  return rows;
}

const MISSING_FIELD_LABEL: Record<PromotionMissingField, string> = {
  identity: '身份',
  personality: '性格关键词',
  background: '人物背景'
};

/** 确认面板可编辑的 P0 字段（与契约 overrides 白名单一致） */
export interface PromotionDraft {
  identity: string;
  personality: string;
  background: string;
}

/** 性格关键词输入：顿号 / 逗号 / 分号 / 换行分隔，去空去重保序 */
export function splitPersonality(value: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value.split(/[、,，;；\n]+/)) {
    const item = raw.trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/** 建档必填项前端预校验（与后端 missing_fields 同口径：身份 / 性格 ≥3 / 背景 100–400 字） */
export function promotionIssues(draft: PromotionDraft): string[] {
  const issues: string[] = [];
  if (draft.identity.trim().length === 0) issues.push('身份不能为空');
  if (splitPersonality(draft.personality).length < 3) issues.push('性格关键词至少 3 条（顿号或逗号分隔）');
  const backgroundLength = draft.background.trim().length;
  if (backgroundLength < 100 || backgroundLength > 400) {
    issues.push(`人物背景需 100–400 字（当前 ${backgroundLength} 字）`);
  }
  return issues;
}

function draftFromPreview(preview: PromoteNovelCharacterPreview): PromotionDraft {
  return {
    identity: preview.fields.identity,
    personality: preview.fields.personality.join('、'),
    background: preview.fields.background
  };
}

function buildRequest(
  index: number,
  mode: CharacterPromotionMode,
  existingId: string | undefined,
  draft: PromotionDraft
): PromoteNovelCharacterInput {
  return {
    character_index: index,
    mode,
    ...(existingId ? { existing_character_id: existingId } : {}),
    overrides: {
      identity: draft.identity.trim(),
      personality: splitPersonality(draft.personality),
      background: draft.background.trim()
    },
    confirm: true
  };
}

interface PromoteDialogProps {
  novelId: string;
  characters: NovelCharacterRow[];
  client: PromoteClient;
  onClose: () => void;
  name: string;
  index: number;
  onPromoted: (message: string) => void;
}

/** 单角色提升确认面板：预览 → 可编辑 P0 → 提交（create / link / merge） */
function PromoteDialog({ novelId, characters, client, onClose, name, index, onPromoted }: PromoteDialogProps): JSX.Element {
  const [preview, setPreview] = useState<PromoteNovelCharacterPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewError, setPreviewError] = useState('');
  const [draft, setDraft] = useState<PromotionDraft>({ identity: '', personality: '', background: '' });
  const [mode, setMode] = useState<CharacterPromotionMode>('create');
  const [existingId, setExistingId] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const loadPreview = useCallback(async (): Promise<void> => {
    setLoading(true);
    setPreviewError('');
    try {
      const result = await client.promoteNovelCharacter(novelId, {
        character_index: index,
        confirm: false
      });
      if (result.status !== 'preview') {
        setPreviewError('预览结果异常，请稍后重试。');
        return;
      }
      setPreview(result);
      setDraft(draftFromPreview(result));
      setMode('create');
      setExistingId(undefined);
    } catch (cause) {
      setPreviewError(knowledgeErrorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [client, index, novelId]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  const issues = useMemo(() => promotionIssues(draft), [draft]);
  const selectedCandidate = preview?.candidates.find((candidate) => candidate.character_id === existingId);
  const alreadyLinked = preview?.current_link !== null && preview?.current_link !== undefined;
  const submitDisabled =
    submitting || preview === null || alreadyLinked || (mode === 'create' && issues.length > 0);
  const submitLabel =
    mode === 'create' ? '创建档案' : mode === 'link_existing' ? '关联档案' : '合并补全';

  async function submit(): Promise<void> {
    if (preview === null || submitting) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      const result = await client.promoteNovelCharacter(novelId, buildRequest(index, mode, existingId, draft));
      if (result.status !== 'promoted') {
        setSubmitError('提交结果异常，请稍后重试。');
        return;
      }
      onPromoted(
        result.created ? `已创建角色档案《${name}》` : `该角色已建档（${name}），本次未重复创建`
      );
      onClose();
    } catch (cause) {
      setSubmitError(knowledgeErrorMessage(cause));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="kb-promote-dialog" role="dialog" aria-modal="true" aria-label={`提升为角色档案：${name}`}>
      <header className="kb-promote-dialog__head">
        <h4>提升为角色档案：{name}</h4>
        <button type="button" className="kb-promote-dialog__close" aria-label="关闭提升面板" onClick={onClose}>
          ✕
        </button>
      </header>

      {loading ? (
        <p className="kb-promote-loading" role="status"><Spinner label="正在生成提升预览…" /></p>
      ) : null}

      {!loading && previewError ? (
        <div className="kb-promote-error" role="alert">
          <p>{previewError}</p>
          <Button variant="secondary" size="sm" onClick={() => void loadPreview()}>重试预览</Button>
        </div>
      ) : null}

      {!loading && preview ? (
        <div className="kb-promote-dialog__body">
          <p className="kb-promote-source">
            来源：本小说角色快照第 {preview.character_index + 1} 条（共 {characters.length} 条）
          </p>

          {preview.missing_fields.length > 0 ? (
            <p className="kb-promote-hint" role="status">
              快照信息不足以直接建档，请补全：{preview.missing_fields.map((field) => MISSING_FIELD_LABEL[field]).join('、')}。
            </p>
          ) : null}

          {alreadyLinked ? (
            <p className="kb-promote-linked" role="status">该角色已建档，无需重复提升。</p>
          ) : null}

          <label className="kb-promote-field">
            <span>身份</span>
            <input
              value={draft.identity}
              maxLength={200}
              placeholder="一句话身份，如「青云城少年」"
              onChange={(event) => setDraft({ ...draft, identity: event.target.value })}
            />
          </label>

          <label className="kb-promote-field">
            <span>性格关键词</span>
            <input
              value={draft.personality}
              placeholder="顿号或逗号分隔，至少 3 条"
              onChange={(event) => setDraft({ ...draft, personality: event.target.value })}
            />
          </label>

          <label className="kb-promote-field">
            <span>人物背景（100–400 字）</span>
            <textarea
              value={draft.background}
              maxLength={400}
              rows={5}
              onChange={(event) => setDraft({ ...draft, background: event.target.value })}
            />
          </label>

          {preview.fields.relationships.length > 0 ? (
            <section className="kb-promote-relationships" aria-label="人物关系">
              <p className="kb-promote-section-title">人物关系（只读）</p>
              <ul>
                {preview.fields.relationships.map((relation, relationIndex) => (
                  <li key={`${relation.target}-${relationIndex}`}>
                    {relation.target} · {relation.relation}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {issues.length > 0 && mode === 'create' ? (
            <ul className="kb-promote-issues" aria-label="待补全项">
              {issues.map((issue) => <li key={issue}>{issue}</li>)}
            </ul>
          ) : null}

          {preview.candidates.length > 0 ? (
            <section className="kb-promote-candidates" aria-label="重名候选">
              <p className="kb-promote-section-title">知识库已有同名或同别名的角色档案</p>
              <ul>
                {preview.candidates.map((candidate) => {
                  const linked = existingId === candidate.character_id && mode === 'link_existing';
                  const merged = existingId === candidate.character_id && mode === 'merge';
                  return (
                    <li key={candidate.character_id} className={linked || merged ? 'is-active' : undefined}>
                      <span className="kb-promote-candidate__name">
                        {candidate.name}（{candidate.matched_on === 'name' ? '姓名命中' : '别名命中'}）
                      </span>
                      <Button
                        variant={linked ? 'primary' : 'secondary'}
                        size="sm"
                        aria-pressed={linked}
                        aria-label={`关联此档案：${candidate.name}`}
                        onClick={() => {
                          setMode('link_existing');
                          setExistingId(candidate.character_id);
                        }}
                      >
                        关联此档案
                      </Button>
                      <Button
                        variant={merged ? 'primary' : 'secondary'}
                        size="sm"
                        aria-pressed={merged}
                        aria-label={`合并到此档案：${candidate.name}`}
                        onClick={() => {
                          setMode('merge');
                          setExistingId(candidate.character_id);
                        }}
                      >
                        合并到此档案
                      </Button>
                    </li>
                  );
                })}
              </ul>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={mode === 'create'}
                onClick={() => {
                  setMode('create');
                  setExistingId(undefined);
                }}
              >
                仍新建档案
              </Button>
            </section>
          ) : null}

          <p className="kb-promote-mode" role="status">
            {mode === 'create'
              ? '将新建角色档案'
              : mode === 'link_existing'
                ? `将关联到已有档案《${selectedCandidate?.name ?? ''}》，不新建`
                : `将合并到已有档案《${selectedCandidate?.name ?? ''}》，只补空字段、不覆盖已有内容`}
          </p>

          {submitError ? <p className="kb-promote-error" role="alert">{submitError}</p> : null}

          <footer className="kb-promote-dialog__actions">
            <Button variant="secondary" size="sm" disabled={submitting} onClick={onClose}>取消</Button>
            <Button
              variant="primary"
              size="sm"
              loading={submitting}
              disabled={submitDisabled}
              onClick={() => void submit()}
            >
              {submitLabel}
            </Button>
          </footer>
        </div>
      ) : null}

      {!loading && !preview && !previewError ? (
        <footer className="kb-promote-dialog__actions">
          <Button variant="secondary" size="sm" onClick={onClose}>取消</Button>
        </footer>
      ) : null}
    </div>
  );
}

interface NovelCharacterPromoteListProps {
  novelId: string;
  characters: NovelCharacterRow[];
  /** 提交成功回调：父级据此刷新条目/角色状态并提示 */
  onPromoted: (message: string) => void;
  client?: PromoteClient;
}

/** 小说「角色」块：未建档角色显示提升入口，已建档角色只显示状态徽标 */
export function NovelCharacterPromoteList({
  novelId,
  characters,
  onPromoted,
  client = knowledgeClient
}: NovelCharacterPromoteListProps): JSX.Element {
  const [pending, setPending] = useState<{ index: number; name: string } | null>(null);

  return (
    <div className="kb-promote-list">
      {characters.map((character) => (
        <div key={`${character.name}-${character.index}`} className="kb-promote-row">
          <p className="kb-promote-row__name">
            <strong>{character.name}</strong>
            {character.linkedCharacterId ? <span className="kb-promote-row__badge">已建档</span> : null}
          </p>
          {character.description ? <p className="kb-promote-row__desc">{character.description}</p> : null}
          {character.relationships.length > 0 ? (
            <p className="kb-promote-row__rel">关系：{character.relationships.join('、')}</p>
          ) : null}
          {character.linkedCharacterId ? null : (
            <Button
              variant="primary"
              size="sm"
              aria-label={`提升为档案：${character.name}`}
              onClick={() => setPending({ index: character.index, name: character.name })}
            >
              提升为档案
            </Button>
          )}
        </div>
      ))}

      {pending ? (
        <PromoteDialog
          novelId={novelId}
          characters={characters}
          index={pending.index}
          name={pending.name}
          client={client}
          onClose={() => setPending(null)}
          onPromoted={onPromoted}
        />
      ) : null}
    </div>
  );
}
