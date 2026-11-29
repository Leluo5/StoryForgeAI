/**
 * Knowledge list card preview + flags (P0 display).
 * Spec: 01-产品与设计/知识库展示优化方案.md
 *
 * Pure functions — safe to unit test; call from list API serializer
 * or edge worker. Does not hit DB.
 */

export const PREVIEW_MAX_CHARS = 80;
export const PREVIEW_PAPER_QUESTION = 40;

export type KnowledgeEntryType =
  | 'article'
  | 'paper'
  | 'novel'
  | 'inspiration'
  | 'setting'
  | 'character'
  | 'plot_template'
  | 'reference_work'
  | 'technique'
  | 'reader_feedback'
  | 'timeline'
  | string;

export type KnowledgeListFlags = {
  has_outline?: boolean;
  favorite?: boolean;
  referenced?: boolean;
  pending_tag_suggest?: boolean;
  unlinked_characters?: number;
};

export type KnowledgeListItemView = {
  id: string;
  type: KnowledgeEntryType;
  title: string;
  updated_at: string;
  tags: string[];
  tag_labels?: string[];
  preview: string;
  flags: KnowledgeListFlags;
};

/** Minimal entry shape needed for preview (structured is type-specific loose object) */
export type EntryForPreview = {
  id: string;
  type: KnowledgeEntryType;
  title: string;
  updated_at: string;
  tags?: string[];
  raw_content?: string;
  structured?: Record<string, unknown> | null;
  favorite?: boolean;
  /** set if any work references this entry */
  referenced?: boolean;
  /** cached suggest exists and not fully applied */
  pending_tag_suggest?: boolean;
};

function ellipsis(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (t.length <= max) return t;
  return t.slice(0, max - 1) + '…';
}

function firstSentence(raw: string): string {
  const t = raw.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const m = t.match(/^(.{1,120}?[。！？.!?\n])/);
  return (m ? m[1] : t).trim();
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/**
 * Type-specific one-line preview. Fallback: raw_content 60–80 chars.
 */
export function buildPreview(entry: EntryForPreview): string {
  const s = entry.structured ?? {};
  const raw = entry.raw_content ?? '';
  const fallback = () => ellipsis(raw, PREVIEW_MAX_CHARS);

  switch (entry.type) {
    case 'article': {
      const summary = asString(s.summary);
      if (summary) return ellipsis(summary, PREVIEW_MAX_CHARS);
      const kp = asArray(s.key_points).map(asString).filter(Boolean);
      if (kp[0]) return ellipsis(kp[0], PREVIEW_MAX_CHARS);
      return fallback();
    }
    case 'paper': {
      const q =
        asString(s.research_question) ||
        asString(s.question) ||
        asString(s.problem);
      return q ? ellipsis(q, PREVIEW_PAPER_QUESTION) : fallback();
    }
    case 'novel': {
      const chars = asArray(s.characters);
      const plot = asArray(s.plot_nodes ?? s.plotNodes);
      const outline = s.outline as Record<string, unknown> | undefined;
      const plotFromOutline = outline
        ? asArray(outline.plot_nodes ?? outline.plotNodes)
        : [];
      const nChar = chars.length;
      const nPlot = plot.length || plotFromOutline.length;
      const parts: string[] = [];
      if (nChar) parts.push(`角色 ${nChar}`);
      if (nPlot) parts.push(`情节节点 ${nPlot}`);
      if (parts.length) return parts.join(' · ');
      const world = asString(s.worldview ?? s.world_setting);
      if (world) return ellipsis(world, PREVIEW_MAX_CHARS);
      return fallback();
    }
    case 'inspiration':
      return ellipsis(firstSentence(raw) || asString(s.refined) || asString(s.text), PREVIEW_MAX_CHARS);
    case 'setting': {
      const paragraphs = asArray(s.paragraphs);
      const first = paragraphs[0] as Record<string, unknown> | string | undefined;
      if (typeof first === 'string' && first) return ellipsis(first, PREVIEW_MAX_CHARS);
      if (first && typeof first === 'object') {
        const c = asString(first.content ?? first.summary);
        if (c) return ellipsis(c, PREVIEW_MAX_CHARS);
      }
      const kp = asArray(s.key_points).map(asString).filter(Boolean);
      if (kp[0]) return ellipsis(kp[0], PREVIEW_MAX_CHARS);
      return fallback();
    }
    case 'character': {
      const identity = asString(s.identity);
      const personality = asArray(s.personality).map(asString).filter(Boolean);
      const bits = [identity, personality[0]].filter(Boolean);
      if (bits.length) return ellipsis(bits.join(' · '), PREVIEW_MAX_CHARS);
      return fallback();
    }
    case 'plot_template': {
      const name = asString(s.structure_name ?? s.name ?? s.pattern);
      const beats = asArray(s.beats ?? s.steps);
      if (name && beats.length) return ellipsis(`${name} · ${beats.length} 拍`, PREVIEW_MAX_CHARS);
      if (beats.length) return `${beats.length} 拍`;
      if (name) return ellipsis(name, PREVIEW_MAX_CHARS);
      return fallback();
    }
    case 'reference_work': {
      const work = asString(s.work_title ?? s.title ?? s.work_name);
      const points = asArray(s.key_points ?? s.takeaways);
      if (work && points.length) return ellipsis(`${work} · 拆解要点 ${points.length}`, PREVIEW_MAX_CHARS);
      if (work) return ellipsis(work, PREVIEW_MAX_CHARS);
      if (points.length) return `拆解要点 ${points.length}`;
      return fallback();
    }
    case 'technique': {
      const scene = asString(s.scenario ?? s.use_case ?? s.summary);
      if (scene) return ellipsis(scene, PREVIEW_MAX_CHARS);
      const steps = asArray(s.steps);
      if (steps.length) return `步骤 ${steps.length}`;
      return fallback();
    }
    case 'reader_feedback': {
      const mood = asString(s.sentiment ?? s.mood);
      const summary = asString(s.summary);
      if (mood && summary) return ellipsis(`${mood} · ${summary}`, PREVIEW_MAX_CHARS);
      if (summary) return ellipsis(summary, PREVIEW_MAX_CHARS);
      if (mood) return mood;
      return fallback();
    }
    case 'timeline': {
      const events = asArray(s.events ?? s.items);
      const start = asString(s.start ?? s.start_at);
      const end = asString(s.end ?? s.end_at);
      if (start && end) return ellipsis(`${start} – ${end}`, PREVIEW_MAX_CHARS);
      if (events.length) return `事件 ${events.length}`;
      return fallback();
    }
    default:
      return fallback();
  }
}

export function buildFlags(entry: EntryForPreview): KnowledgeListFlags {
  const s = entry.structured ?? {};
  const flags: KnowledgeListFlags = {};

  if (entry.favorite) flags.favorite = true;
  if (entry.referenced) flags.referenced = true;
  if (entry.pending_tag_suggest) flags.pending_tag_suggest = true;

  if (entry.type === 'novel') {
    const outline = s.outline;
    const hasOutline =
      outline != null &&
      typeof outline === 'object' &&
      Object.keys(outline as object).length > 0;
    if (hasOutline) flags.has_outline = true;

    const chars = asArray(s.characters) as Array<Record<string, unknown>>;
    const unlinked = chars.filter((c) => c && !c.linked_character_id).length;
    if (unlinked > 0) flags.unlinked_characters = unlinked;
  }

  // usage tag「待拆解」可由序列化层根据 tags 再设；此处不强制
  return flags;
}

/**
 * Map DB row → list item view fields (tags/labels resolved by caller).
 */
export function toListItemView(
  entry: EntryForPreview,
  tagLabels?: string[],
): Omit<KnowledgeListItemView, 'tags'> & { tags: string[]; tag_labels?: string[] } {
  return {
    id: entry.id,
    type: entry.type,
    title: entry.title,
    updated_at: entry.updated_at,
    tags: entry.tags ?? [],
    tag_labels: tagLabels,
    preview: buildPreview(entry),
    flags: buildFlags(entry),
  };
}

/** Tag display order: theme → element → usage → rest (caller supplies category by slug) */
export const TAG_CATEGORY_PRIORITY: Record<string, number> = {
  theme: 0,
  element: 1,
  usage: 2,
  mood: 3,
  craft: 4,
  entity: 5,
  custom: 6,
};

export function sortTagsForCard(
  slugs: string[],
  categoryBySlug: Record<string, string>,
  limit: number,
): { shown: string[]; more: number } {
  const sorted = [...slugs].sort((a, b) => {
    const ca = TAG_CATEGORY_PRIORITY[categoryBySlug[a] ?? 'custom'] ?? 9;
    const cb = TAG_CATEGORY_PRIORITY[categoryBySlug[b] ?? 'custom'] ?? 9;
    return ca - cb;
  });
  return {
    shown: sorted.slice(0, limit),
    more: Math.max(0, sorted.length - limit),
  };
}
