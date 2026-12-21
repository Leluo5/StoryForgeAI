// ============================================================================
// RA-4 T05 流程 A · 小说快照角色「提升为档案」前端入口
// 依据：docs/01-产品与设计/角色档案-卷R2-提升与弧光.md#part-r2-promote
//
// 职责：在小说条目的「角色」结构化块内，为未建档角色提供「提升为档案」：
//   - 点击后调既有预览接口（confirm=false），展示将创建的字段、缺失项与重名候选；
//   - D-4 标签携带：预览区展示服务端将携带的标签（角色名实体 / 小说继承 / 手动新增，
//     并按 tag_scope 标注作品域或全局），可删除、可手动新增（展示名或 slug），上限 20；
//     可调整 tag_scope（默认沿用预览返回值），确认时随 tags / tag_scope 一起提交；
//   - 确认后调提交接口（confirm=true），沿用契约的 create / link_existing / merge；
//   - 幂等回放（created=false）提示「已建档、未重复创建」，失败走统一错误文案；
//   - 已建档（快照带 linked_character_id）的角色不显示提升入口。
// 边界：不新增路由与接口、不扩契约；标签细则见 docs/01-产品与设计/角色档案-卷R2-提升与弧光.md#part-r2-tags。
// ============================================================================

import { useCallback, useEffect, useMemo, useState, type JSX } from 'react';
import { Button, Spinner } from '@storyforge/ui';
import { KNOWLEDGE_TAG_COUNT_MAX, KNOWLEDGE_TAG_NAME_MAX } from '@storyforge/contracts';
import type {
  CharacterPromotionMode,
  CharacterPromotionResolvedTagScope,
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

// ───────────────────── D-4 标签携带（卷 R2 第二部 §四 / §七） ─────────────────────

/** 单次提交的标签上限（与契约 tags 数组上限一致） */
export const PROMOTION_TAG_LIMIT = KNOWLEDGE_TAG_COUNT_MAX;

/** 标签来源：仅用于面板分组展示，实际写入域由 tag_scope + 角色名判定 */
export type PromotionTagSource = 'entity' | 'inherited' | 'manual';

/** 面板内的可编辑标签（只存展示名；域由当前 tag_scope 推导，与服务端规则一致） */
export interface PromotionTagDraft {
  name: string;
  source: PromotionTagSource;
}

const TAG_SOURCE_LABEL: Record<PromotionTagSource, string> = {
  entity: '角色名实体（entity）',
  inherited: '小说继承（theme / element）',
  manual: '手动新增'
};

const TAG_SOURCE_ORDER: PromotionTagSource[] = ['entity', 'inherited', 'manual'];

/** 前端去重口径：去首尾空白 + 小写（服务端另有 tagSlug 归一，前端只做保守比较） */
export function normalizeTagName(value: string): string {
  return value.trim().toLowerCase();
}

/** 角色名同名标签由服务端按 entity 域写入（细则 §3.1） */
export function isEntityTagName(name: string, characterName: string): boolean {
  const key = normalizeTagName(name);
  return key !== '' && key === normalizeTagName(characterName);
}

/** 预览响应 → 可编辑标签草稿：按 tag_refs 顺序保留服务端口径，同名片去重 */
export function promotionTagsFromPreview(preview: PromoteNovelCharacterPreview): PromotionTagDraft[] {
  const seen = new Set<string>();
  const drafts: PromotionTagDraft[] = [];
  for (const ref of preview.tag_refs) {
    const key = normalizeTagName(ref.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    drafts.push({
      name: ref.name,
      source: isEntityTagName(ref.name, preview.snapshot.name) ? 'entity' : 'inherited'
    });
  }
  return drafts;
}

/** 标签写入域展示文案：作品域给短 id，null 即作者全局域 */
export function tagScopeLabel(workId: string | null): string {
  return workId ? `作品域（${workId.slice(0, 8)}）` : '全局（作者域）';
}

/** 单个标签的写入域：角色名同名走 entity 域，其余走普通标签域 */
export function tagWorkId(
  name: string,
  characterName: string,
  scope: CharacterPromotionResolvedTagScope
): string | null {
  return isEntityTagName(name, characterName) ? scope.entity_work_id : scope.work_id;
}

function buildRequest(
  index: number,
  mode: CharacterPromotionMode,
  existingId: string | undefined,
  draft: PromotionDraft,
  tags: PromotionTagDraft[],
  tagScope: CharacterPromotionResolvedTagScope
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
    // 最终以面板列表为准：删空的标签不写入，手动新增的按展示名或 slug 交由服务端归一
    tags: tags.map((tag) => tag.name),
    tag_scope: { work_id: tagScope.work_id, entity_work_id: tagScope.entity_work_id },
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
  const [tags, setTags] = useState<PromotionTagDraft[]>([]);
  const [tagScope, setTagScope] = useState<CharacterPromotionResolvedTagScope>({
    work_id: null,
    entity_work_id: null
  });
  const [tagInput, setTagInput] = useState('');
  const [tagError, setTagError] = useState('');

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
      setTags(promotionTagsFromPreview(result));
      // tag_scope 默认沿用预览返回值，面板允许按契约字段调整
      setTagScope({ work_id: result.tag_scope.work_id, entity_work_id: result.tag_scope.entity_work_id });
      setTagInput('');
      setTagError('');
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
  const tagsOverLimit = tags.length > PROMOTION_TAG_LIMIT;
  const tagLimitReached = tags.length >= PROMOTION_TAG_LIMIT;
  const submitDisabled =
    submitting ||
    preview === null ||
    alreadyLinked ||
    tagsOverLimit ||
    (mode === 'create' && issues.length > 0);
  const submitLabel =
    mode === 'create' ? '创建档案' : mode === 'link_existing' ? '关联档案' : '合并补全';

  function removeTag(tagName: string): void {
    setTags((prev) => prev.filter((tag) => tag.name !== tagName));
    setTagError('');
  }

  /** 手动新增：接受展示名或 slug，去重后按来源分组（与角色同名归入 entity） */
  function addTag(): void {
    const value = tagInput.trim();
    if (!value || tagLimitReached) return;
    if (tags.some((tag) => normalizeTagName(tag.name) === normalizeTagName(value))) {
      setTagError(`标签「${value}」已在列表中。`);
      return;
    }
    setTags((prev) => [
      ...prev,
      { name: value, source: isEntityTagName(value, preview?.snapshot.name ?? name) ? 'entity' : 'manual' }
    ]);
    setTagInput('');
    setTagError('');
  }

  async function submit(): Promise<void> {
    if (preview === null || submitting) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      const result = await client.promoteNovelCharacter(
        novelId,
        buildRequest(index, mode, existingId, draft, tags, tagScope)
      );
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

          <section className="kb-promote-tags" aria-label="将携带的标签">
            <p className="kb-promote-section-title">
              将携带的标签（{tags.length}/{PROMOTION_TAG_LIMIT}）
            </p>
            <p className="kb-promote-hint">
              服务端按角色名实体、小说 theme / element 白名单携带；可删除或手动新增（展示名或 slug）。
            </p>
            {TAG_SOURCE_ORDER.map((source) => {
              const items = tags.filter((tag) => tag.source === source);
              if (items.length === 0) return null;
              return (
                <div key={source} className="kb-promote-tag-group">
                  <p className="kb-promote-tag-group__label">{TAG_SOURCE_LABEL[source]}</p>
                  <ul className="kb-promote-tag-list" aria-label={`${TAG_SOURCE_LABEL[source]}标签`}>
                    {items.map((tag) => (
                      <li key={`${source}-${tag.name}`} className="kb-promote-tag">
                        <span className="kb-promote-tag__name">{tag.name}</span>
                        <span className="kb-promote-tag__scope">
                          {tagScopeLabel(tagWorkId(tag.name, preview.snapshot.name, tagScope))}
                        </span>
                        <button
                          type="button"
                          className="kb-promote-tag__remove"
                          aria-label={`删除标签：${tag.name}`}
                          onClick={() => removeTag(tag.name)}
                        >
                          ✕
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
            {tags.length === 0 ? (
              <p className="kb-promote-hint" role="status">当前不携带任何标签，可手动新增。</p>
            ) : null}
            <div className="kb-promote-tag-add">
              <input
                aria-label="新增标签"
                value={tagInput}
                maxLength={KNOWLEDGE_TAG_NAME_MAX}
                placeholder="标签展示名或 slug"
                disabled={tagLimitReached}
                onChange={(event) => {
                  setTagInput(event.target.value);
                  setTagError('');
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  addTag();
                }}
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={tagLimitReached || tagInput.trim() === ''}
                onClick={addTag}
              >
                添加标签
              </Button>
            </div>
            {tagLimitReached ? (
              <p className="kb-promote-hint" role="status">
                最多 {PROMOTION_TAG_LIMIT} 个标签，已达上限（删除后可新增）。
              </p>
            ) : null}
            {tagError ? <p className="kb-promote-error" role="alert">{tagError}</p> : null}
            {tagsOverLimit ? (
              <p className="kb-promote-error" role="alert">
                当前 {tags.length} 个标签超过上限 {PROMOTION_TAG_LIMIT}，请删除后再提交。
              </p>
            ) : null}

            <div className="kb-promote-tag-scope" role="group" aria-label="标签写入域">
              <p className="kb-promote-section-title">标签写入域</p>
              {preview.tag_scope.work_id === null && preview.tag_scope.entity_work_id === null ? (
                <p className="kb-promote-hint">来源小说在全局库：标签写入作者域，角色名不自动建实体标签。</p>
              ) : (
                <>
                  <label className="kb-promote-field">
                    <span>普通标签</span>
                    <select
                      aria-label="普通标签写入域"
                      value={tagScope.work_id ?? ''}
                      onChange={(event) =>
                        setTagScope((prev) => ({ ...prev, work_id: event.target.value || null }))
                      }
                    >
                      {preview.tag_scope.work_id ? (
                        <option value={preview.tag_scope.work_id}>{tagScopeLabel(preview.tag_scope.work_id)}</option>
                      ) : null}
                      <option value="">全局（作者域）</option>
                    </select>
                  </label>
                  <label className="kb-promote-field">
                    <span>角色名实体</span>
                    <select
                      aria-label="角色名实体写入域"
                      value={tagScope.entity_work_id ?? ''}
                      onChange={(event) =>
                        setTagScope((prev) => ({ ...prev, entity_work_id: event.target.value || null }))
                      }
                    >
                      {preview.tag_scope.entity_work_id ? (
                        <option value={preview.tag_scope.entity_work_id}>
                          {tagScopeLabel(preview.tag_scope.entity_work_id)}
                        </option>
                      ) : null}
                      <option value="">不建实体标签（全局）</option>
                    </select>
                  </label>
                </>
              )}
            </div>
          </section>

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
