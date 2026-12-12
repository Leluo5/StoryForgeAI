import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type {
  CharacterDuplicateCandidate,
  CreateCharacterAppearanceRequest,
  CreateCharacterAppearanceResult
} from '@storyforge/contracts';
import { CharacterEntity } from '../database/character.entity';
import { CharacterAliasEntity } from '../database/character-alias.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { WorkEntity } from '../database/work.entity';
import { normalizeName } from './character-candidate.normalize';
import { CharacterService, type CreateCharacterInput } from './character.service';
import { CharacterAppearanceService } from './character-appearance.service';

// RA-4 T05 流程 B：出场建档（技术方案 §3.1）。
// - roleMarks / M3c-2 锚点 / 手动标记 → 作品 characters 行（detached，不写 linked_character_id）；
// - 姓名 + 别名在同作品内查重，命中返回候选（不自动合并；合并走既有 merge/restore）；
// - 可选同批写章节出场记录（source 三选一），与流程 A 互不写字段。

@Injectable()
export class CharacterPromotionService {
  constructor(
    @Inject(CharacterService) private readonly characters: CharacterService,
    @Inject(CharacterAppearanceService) private readonly appearances: CharacterAppearanceService,
    @Inject(DataSource) private readonly dataSource: DataSource
  ) {}

  async createFromAppearance(
    authorId: string,
    workId: string,
    input: CreateCharacterAppearanceRequest
  ): Promise<CreateCharacterAppearanceResult> {
    const work = await this.dataSource
      .getRepository(WorkEntity)
      .findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');

    if (input.chapter_id) {
      const chapter = await this.dataSource
        .getRepository(ChapterEntity)
        .findOneBy({ id: input.chapter_id, work_id: workId });
      if (!chapter) throw new NotFoundException('章节不存在或不属于该作品');
    }

    if (!input.allow_duplicate) {
      const candidates = await this.findCandidates(workId, input.name, input.aliases ?? []);
      if (candidates.length > 0) {
        return { status: 'duplicate', character_id: null, appearance_id: null, candidates };
      }
    }

    const payload: CreateCharacterInput = {
      name: input.name,
      aliases: input.aliases ?? [],
      ...(input.identity !== undefined ? { identity: input.identity } : {}),
      ...(input.personality !== undefined ? { personality: input.personality } : {}),
      ...(input.experience !== undefined ? { experience: input.experience } : {})
    };
    const character = await this.characters.create(authorId, workId, payload);

    let appearanceId: string | null = null;
    if (input.chapter_id) {
      const appearance = await this.appearances.recordAppearance(
        authorId,
        workId,
        input.chapter_id,
        {
          character_id: character.id,
          source: input.source,
          ...(input.confidence !== undefined ? { confidence: input.confidence } : {})
        }
      );
      appearanceId = appearance.id;
    }

    return {
      status: 'created',
      character_id: character.id,
      appearance_id: appearanceId,
      candidates: []
    };
  }

  /** 同作品姓名 + 别名查重（只返回候选，不自动合并） */
  private async findCandidates(
    workId: string,
    name: string,
    aliases: string[]
  ): Promise<CharacterDuplicateCandidate[]> {
    const characters = await this.dataSource.getRepository(CharacterEntity).find({
      where: { work_id: workId, status: 'active' },
      select: ['id', 'name']
    });
    if (characters.length === 0) return [];

    const aliasRows = await this.dataSource
      .getRepository(CharacterAliasEntity)
      .find({ where: { work_id: workId } });
    const aliasKeysByCharacter = new Map<string, Set<string>>();
    for (const row of aliasRows) {
      const keys = aliasKeysByCharacter.get(row.character_id) ?? new Set<string>();
      if (row.alias_key) keys.add(row.alias_key);
      aliasKeysByCharacter.set(row.character_id, keys);
    }

    const nameKey = normalizeName(name);
    const inputAliasKeys = new Set(
      aliases.map((alias) => normalizeName(alias)).filter((key) => key.length > 0)
    );

    const candidates: CharacterDuplicateCandidate[] = [];
    for (const character of characters) {
      const characterNameKey = normalizeName(character.name);
      const characterAliasKeys = aliasKeysByCharacter.get(character.id) ?? new Set<string>();
      // 姓名命中：输入姓名 = 角色姓名，或输入别名 = 角色姓名
      // 别名命中：输入姓名 = 角色别名，或任一输入别名 = 角色别名
      const nameHit = characterNameKey === nameKey || inputAliasKeys.has(characterNameKey);
      const aliasHit =
        characterAliasKeys.has(nameKey) ||
        [...inputAliasKeys].some((key) => characterAliasKeys.has(key));
      if (!nameHit && !aliasHit) continue;
      candidates.push({
        character_id: character.id,
        name: character.name,
        matched_on: nameHit ? 'name' : 'alias'
      });
      if (candidates.length >= 10) break;
    }
    return candidates;
  }
}
