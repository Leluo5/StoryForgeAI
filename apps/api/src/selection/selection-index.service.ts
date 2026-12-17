import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type {
  SelectionCharacterEntry,
  SelectionCharacterIndexResponse,
  SelectionKnowledgeEntry,
  SelectionKnowledgeIndexResponse,
  SelectionThresholds
} from '@storyforge/contracts';
import { env } from '../config/env';

// W22 选区菜单 P1/P2 · 实体索引（设计 §3.2）
// 职责：给选区菜单提供「人名 / 设定词」匹配用的轻量索引。
// 口径：
//   - 「设定词」索引把知识条目与「设定集」（entry_type='setting'）合并成一份，不另建索引；
//   - 「最近出场」只投影 chapter_character_appearances（W20 已定为权威数据源），不新建来源；
//   - 缓存服务端为主：进程内 30s TTL，前端只在请求失败时用本地持久化兜底；
//   - 匹配阈值随响应下发（默认语义 0.6 / 人名 0.7），前端不硬编码。
// 边界：只读；不写库、不落任务；无外部依赖（知识库/角色缺失时返回空列表，不影响菜单）。

/** 服务端索引缓存 TTL：短 TTL 保证作者改完角色/知识后菜单很快能看到 */
export const SELECTION_INDEX_CACHE_TTL_MS = 30_000;

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

interface CharacterRow {
  id: string;
  name: string;
  identity: string | null;
  aliases: string[] | null;
  updated_at: Date | string;
  alias_updated_at: Date | string | null;
}

interface AppearanceRow {
  character_id: string;
  chapter_id: string;
  chapter_title: string;
  chapter_position: number | string;
}

interface KnowledgeRow {
  id: string;
  title: string;
  entry_type: string;
  library_scope: string;
  tags: string[] | null;
  updated_at: Date | string;
  tag_updated_at: Date | string | null;
}

function toTime(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}

/** 内容版本：取索引内所有可影响匹配结果的时间戳最大值（毫秒串） */
function versionOf(times: number[]): string {
  return String(times.reduce((max, time) => (time > max ? time : max), 0));
}

@Injectable()
export class SelectionIndexService {
  private readonly cache = new Map<string, CacheEntry<unknown>>();

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /** 生效阈值（服务端配置，口径 6） */
  thresholds(): SelectionThresholds {
    return { semantic: env.SELECTION_SEMANTIC_THRESHOLD, name: env.SELECTION_NAME_THRESHOLD };
  }

  /** 清空进程内缓存（测试与手动刷新用） */
  clearCache(): void {
    this.cache.clear();
  }

  /**
   * 角色索引：按作品取 active 角色 + 别名 + 最近出场章节。
   * 最近出场只认 chapter_character_appearances（deleted_at IS NULL），按「卷序 → 章序」取最大。
   */
  async characterIndex(authorId: string, workId: string): Promise<SelectionCharacterIndexResponse> {
    return this.cached(`characters:${authorId}:${workId}`, async () => {
      const manager = this.dataSource.manager;
      await this.assertWork(manager, authorId, workId);

      const rows: CharacterRow[] = await manager.query(
        `SELECT c.id,
                c.name,
                c.identity,
                c.updated_at,
                COALESCE(array_agg(DISTINCT a.alias) FILTER (WHERE a.alias IS NOT NULL), '{}') AS aliases,
                MAX(a.created_at) AS alias_updated_at
         FROM characters c
         LEFT JOIN character_aliases a ON a.character_id = c.id
         WHERE c.work_id = $1 AND c.status = 'active' AND c.merged_into_id IS NULL
         GROUP BY c.id
         ORDER BY c.name ASC`,
        [workId]
      );

      const appearances: AppearanceRow[] = await manager.query(
        `SELECT DISTINCT ON (ap.character_id)
                ap.character_id,
                ch.id AS chapter_id,
                ch.title AS chapter_title,
                (COALESCE(v.position, 0) * 100000 + ch.position) AS chapter_position
         FROM chapter_character_appearances ap
         JOIN chapters ch ON ch.id = ap.chapter_id AND ch.work_id = ap.work_id
         LEFT JOIN volumes v ON v.id = ch.volume_id
         WHERE ap.work_id = $1 AND ap.deleted_at IS NULL
         ORDER BY ap.character_id, COALESCE(v.position, 0) DESC, ch.position DESC, ch.id DESC`,
        [workId]
      );
      const latest = new Map<string, AppearanceRow>();
      for (const row of Array.isArray(appearances) ? appearances : []) latest.set(row.character_id, row);

      const characters: SelectionCharacterEntry[] = (Array.isArray(rows) ? rows : []).map((row) => {
        const appearance = latest.get(row.id);
        return {
          id: row.id,
          name: row.name,
          identity: row.identity,
          aliases: Array.isArray(row.aliases) ? row.aliases : [],
          last_appearance: appearance
            ? {
                chapter_id: appearance.chapter_id,
                chapter_title: appearance.chapter_title,
                chapter_position: Number(appearance.chapter_position)
              }
            : null
        };
      });

      const version = versionOf([
        ...(Array.isArray(rows) ? rows : []).flatMap((row) => [toTime(row.updated_at), toTime(row.alias_updated_at)])
      ]);
      return { work_id: workId, version, thresholds: this.thresholds(), characters };
    });
  }

  /**
   * 设定词索引：作品级条目 + 作者全局条目合并（与推荐召回池同口径），
   * setting 与其它类型同列（口径 1）；作品私有条目只对归属作品可见。
   */
  async knowledgeIndex(authorId: string, workId: string): Promise<SelectionKnowledgeIndexResponse> {
    return this.cached(`knowledge:${authorId}:${workId}`, async () => {
      const manager = this.dataSource.manager;
      await this.assertWork(manager, authorId, workId);

      const rows: KnowledgeRow[] = await manager.query(
        `SELECT e.id,
                e.title,
                e.entry_type,
                e.library_scope,
                e.updated_at,
                COALESCE(array_agg(DISTINCT t.name) FILTER (WHERE t.name IS NOT NULL), '{}') AS tags,
                MAX(t.updated_at) AS tag_updated_at
         FROM knowledge_entries e
         LEFT JOIN knowledge_entry_tags et ON et.entry_id = e.id
         LEFT JOIN knowledge_tags t ON t.id = et.tag_id AND t.status = 'active'
         WHERE e.owner_id = $1
           AND e.deleted_at IS NULL
           AND (
             (e.library_scope = 'work' AND e.work_id = $2)
             OR (e.library_scope = 'global' AND (e.visibility <> 'work' OR e.home_work_id = $2))
           )
         GROUP BY e.id
         ORDER BY e.title ASC`,
        [authorId, workId]
      );

      const entries: SelectionKnowledgeEntry[] = (Array.isArray(rows) ? rows : []).map((row) => ({
        id: row.id,
        title: row.title,
        entry_type: row.entry_type,
        tags: Array.isArray(row.tags) ? row.tags : [],
        library_scope: row.library_scope === 'work' ? 'work' : 'global'
      }));
      const version = versionOf(
        (Array.isArray(rows) ? rows : []).flatMap((row) => [toTime(row.updated_at), toTime(row.tag_updated_at)])
      );
      return { work_id: workId, version, thresholds: this.thresholds(), entries };
    });
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key) as CacheEntry<T> | undefined;
    const now = Date.now();
    if (hit && hit.expiresAt > now) return hit.value;
    const value = await load();
    this.cache.set(key, { value, expiresAt: now + SELECTION_INDEX_CACHE_TTL_MS });
    return value;
  }

  /** 作品归属校验：不属于当前作者或无此作品 → 404（与其它作品级只读端点一致） */
  private async assertWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const works: unknown[] = await manager.query(
      `SELECT id FROM works WHERE id = $1 AND author_id = $2 LIMIT 1`,
      [workId, authorId]
    );
    if (!Array.isArray(works) || works.length === 0) {
      throw new NotFoundException({ code: 'SELECTION_INDEX_WORK_NOT_FOUND', message: '作品不存在' });
    }
  }
}
