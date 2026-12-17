import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AnnotationRef } from '@storyforge/contracts';
import type { AnnotationAdapter, AnnotationQueryContext } from './annotation.types';

// M-Ed-6 T03 角色锚点适配器（设计 02 §4.3）
// 数据源：character_text_anchors + characters。
// 口径：
//   - dismissed 不返回；默认只返回 active；显式请求 state=invalid 时返回 invalid（含失效原因）；
//   - 显示名优先 characters.name，matched_name 仅兜底；
//   - 段落锚点 -> paragraph + pid + excerpt；stale 仅在 invalid 时为 true。

interface CharacterAnchorRow {
  character_id: string;
  paragraph_pid: string;
  matched_name: string;
  excerpt: string;
  status: 'active' | 'invalid' | 'dismissed';
  invalid_reason: string | null;
  name: string | null;
  updated_at: Date | string;
}

@Injectable()
export class CharacterAnnotationAdapter implements AnnotationAdapter {
  readonly name = 'character';
  readonly kinds = ['character_mark'] as const;

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async load(context: AnnotationQueryContext): Promise<AnnotationRef[]> {
    const includeInvalid = context.states?.has('invalid') === true;
    const rows: CharacterAnchorRow[] = await this.dataSource.query(
      `SELECT a.character_id, a.paragraph_pid, a.matched_name, a.excerpt, a.status,
              a.invalid_reason, c.name, a.updated_at
       FROM character_text_anchors a
       LEFT JOIN characters c ON c.id = a.character_id
       WHERE a.work_id = $1 AND a.chapter_id = $2
         AND a.dismissed_at IS NULL
         AND a.status = ANY($3::text[])
       ORDER BY a.created_at ASC`,
      [context.workId, context.chapterId, includeInvalid ? ['active', 'invalid'] : ['active']]
    );
    const annotations: AnnotationRef[] = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const invalid = row.status === 'invalid';
      annotations.push({
        id: `character-anchor:${row.character_id}:${row.paragraph_pid}`,
        kind: 'character_mark',
        chapter_id: context.chapterId,
        anchor: { type: 'paragraph', pid: row.paragraph_pid, excerpt: row.excerpt.slice(0, 120) },
        source: {
          type: 'character',
          id: row.character_id,
          label: (row.name ?? row.matched_name).slice(0, 200),
          status: invalid ? (row.invalid_reason ?? 'invalid') : 'active',
          jump: { surface: 'character', id: row.character_id }
        },
        state: invalid ? 'invalid' : 'active',
        stale: invalid,
        priority: 'P2',
        form: 'inline',
        updated_at: new Date(row.updated_at).toISOString()
      });
    }
    return annotations;
  }
}
