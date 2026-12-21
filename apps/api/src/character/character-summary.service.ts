import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type {
  CharacterRelation,
  CharacterSummaryResponse
} from '@storyforge/contracts';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterAppearanceService } from './character-appearance.service';
import { CharacterService } from './character.service';

/**
 * 右栏角色就地卡摘要（docs/01-产品与设计/工作台壳层-卷UI1-右侧面板.md §4.2）：
 * `GET /works/:workId/characters/:characterId/summary` 一次返回
 * 身份（character）、关系一跳（relations）与最近出场（recent_appearances）。
 *
 * 归属校验全部复用既有读取层：CharacterService.get 校验作品归属与角色归属；
 * 最近出场由 CharacterAppearanceService 复用出场表 chapter_character_appearances，
 * 不新建数据源、不写第二份出场数据。
 */
@Injectable()
export class CharacterSummaryService {
  constructor(
    @Inject(CharacterService) private readonly characters: CharacterService,
    @Inject(CharacterAppearanceService) private readonly appearances: CharacterAppearanceService,
    @Inject(DataSource) private readonly dataSource: DataSource
  ) {}

  async summary(
    authorId: string,
    workId: string,
    characterId: string
  ): Promise<CharacterSummaryResponse> {
    const character = await this.characters.get(authorId, workId, characterId);
    const [relations, recentAppearances] = await Promise.all([
      this.dataSource.getRepository(CharacterRelationEntity).find({
        where: [
          { work_id: workId, source_id: characterId },
          { work_id: workId, target_id: characterId }
        ],
        order: { created_at: 'ASC' }
      }),
      this.appearances.listRecentAppearances(authorId, workId, characterId)
    ]);

    return {
      character,
      relations: relations.map(toRelation),
      recent_appearances: recentAppearances
    };
  }
}

/** 实体 → 契约：日期统一 ISO 字符串，字段与 characterRelationSchema 一一对齐 */
function toRelation(entity: CharacterRelationEntity): CharacterRelation {
  return {
    id: entity.id,
    work_id: entity.work_id,
    source_id: entity.source_id,
    target_id: entity.target_id,
    type_id: entity.type_id,
    directed: entity.directed,
    label: entity.label,
    reverse_label: entity.reverse_label,
    color: entity.color,
    line_style: entity.line_style,
    tag: entity.tag,
    origin: entity.origin,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}
