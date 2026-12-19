import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { CharacterAliasEntity } from '../../database/character-alias.entity';
import type { CharacterEntity } from '../../database/character.entity';
import type { PlotNodeEntity } from '../../database/plot-node.entity';
import { RuntimeFlagsService } from '../../runtime-flags/runtime-flags.service';
import {
  CharacterProfileResolver,
  type CharacterProfileResolution
} from '../character-profile.resolver';

// M3c-7 T02 数据源适配（技术方案 §2.1、任务规划 T02、门禁 G1）
// - 所有查询按 work_id（标签额外按作者域）批量执行，查询次数与角色/关系数量无关，禁止 N+1
// - 合并视图复用 CharacterProfileResolver：全局 character 档案 + 作品覆盖，只读；
//   RA-0 开关关闭时 resolver 返回空 Map，视图自动退化到 characters 现有列（零额外查询）
// - 跨作品隔离：每条 SQL 都带 work_id 条件（D11）；节点经 plot_trees.work_id 收敛
// - 只读：不写任何业务表，标签/别名/档案均不落库
// - 悬空关系（端点不在本作品可用角色集内）单独返回，供 T04 记入 meta.missing_relations

/** 关系行：附带关系类型快照与归一分组（T04 据此算 P0–P3 与 1 跳资格） */
export interface SubgraphRelationSource {
  id: string;
  source_id: string;
  target_id: string;
  directed: boolean;
  label: string;
  reverse_label: string | null;
  type_code: string;
  type_label: string;
  group_key: string;
}

interface NodeOwnerRow {
  node_id: string;
  character_id: string;
}

interface CharacterTagRow {
  character_id: string;
  name: string;
}

interface AppearanceRow {
  character_id: string;
  confidence: string;
}

/** 章节出场（RA-4 表；仅未软失效、且角色仍可用） */
export interface SubgraphAppearanceSource {
  character_id: string;
  confidence: number;
}

/**
 * 子图数据源快照：一次 load 内的只读视图。
 * 后续 T03–T06 全部基于本结构计算，不再回查数据库。
 */
export interface SubgraphSourceData {
  work_id: string;
  /** 本作品可用角色（已排除归档/合并），按 name_key、id 稳定排序 */
  characters: CharacterEntity[];
  characterById: Map<string, CharacterEntity>;
  /** RA-0 合并视图结果；开关关闭时为空 Map（调用方回落到 characters 列） */
  profiles: Map<string, CharacterProfileResolution>;
  /** 两端都在本作品可用角色集内的关系 */
  relations: SubgraphRelationSource[];
  /** 以角色为端点的邻接表（双向登记；自环只登记一次） */
  relationsByCharacter: Map<string, SubgraphRelationSource[]>;
  /** 端点缺失的关系（对端已归档/合并或数据悬空），不猜 id */
  danglingRelations: SubgraphRelationSource[];
  /** 本作品剧情树下的节点 */
  nodes: PlotNodeEntity[];
  nodeById: Map<string, PlotNodeEntity>;
  /** 节点 → 归属角色（仅本作品可用角色） */
  characterIdsByNode: Map<string, string[]>;
  /** 角色 → 所属节点（节点归属反查） */
  nodeIdsByCharacter: Map<string, string[]>;
  /** 角色 → 知识库标签名（仅 linked 档案、author/work 域内 active 标签，≤20） */
  tagsByCharacter: Map<string, string[]>;
  /** 章节出场（未传 chapterId 时为空；T03 scene_write 种子用，RA-4 已交付） */
  chapterAppearances: SubgraphAppearanceSource[];
}

/** 单角色标签上限，与契约 subgraphNodeSchema.tags 一致 */
const MAX_TAGS_PER_CHARACTER = 20;

@Injectable()
export class SubgraphSourceLoader {
  private readonly profileResolver: CharacterProfileResolver;

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    /** 批次 4：CHARACTER_PROFILE_LINKING 运行态判定（透传给合并读取层）；缺省注入时回落 env */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {
    this.profileResolver = new CharacterProfileResolver(dataSource, this.runtimeFlags);
  }

  /**
   * 加载作品图谱快照。固定 6 次查询 +（存在 linked 角色时）RA-0 的 2 次批量查询
   * +（传入 chapterId 时）1 次章节出查询。
   * @param authorId 作者 id：用于 RA-0 全局档案与作者域标签过滤
   * @param workId 作品 id：所有查询的收敛条件，跨作品数据不会进入（D11）
   * @param options.chapterId 可选章节 id，用于加载出场角色（T03 scene_write 种子）
   */
  async load(
    authorId: string,
    workId: string,
    options?: { chapterId?: string | null }
  ): Promise<SubgraphSourceData> {
    const chapterId = options?.chapterId ?? null;
    const characters = await this.dataSource.query<CharacterEntity[]>(
      `SELECT c.*
         FROM characters c
        WHERE c.work_id = $1
          AND c.archived_at IS NULL
          AND c.merged_into_id IS NULL
        ORDER BY c.name_key, c.id`,
      [workId]
    );
    const characterById = new Map(characters.map((character) => [character.id, character]));

    const [aliasRows, relationRows, nodes, ownerRows, tagRows, appearanceRows] = await Promise.all([
      this.dataSource.query<CharacterAliasEntity[]>(
        `SELECT ca.*
           FROM character_aliases ca
          WHERE ca.work_id = $1
          ORDER BY ca.character_id, ca.alias`,
        [workId]
      ),
      // 关系类型快照：code 供归一化，group_key 供 T04 映射 P0–P3
      this.dataSource.query<SubgraphRelationSource[]>(
        `SELECT r.id, r.source_id, r.target_id, r.directed, r.label, r.reverse_label,
                rt.code AS type_code, rt.label AS type_label, rt.group_key
           FROM character_relations r
           JOIN character_relation_types rt
             ON rt.id = r.type_id AND rt.work_id = r.work_id
          WHERE r.work_id = $1
          ORDER BY r.id`,
        [workId]
      ),
      this.dataSource.query<PlotNodeEntity[]>(
        `SELECT n.*
           FROM plot_nodes n
           JOIN plot_trees t ON t.id = n.tree_id
          WHERE t.work_id = $1
          ORDER BY n.id`,
        [workId]
      ),
      this.dataSource.query<NodeOwnerRow[]>(
        `SELECT o.node_id, o.character_id
           FROM plot_node_character_owners o
          WHERE o.work_id = $1
          ORDER BY o.node_id, o.character_id`,
        [workId]
      ),
      // 标签：仅 linked 角色（source_character_id 指向全局条目），
      // 只取 author 域（本人、work_id 为空）与当前作品域内 active 标签（技术方案 §2.1/§4.3）
      this.dataSource.query<CharacterTagRow[]>(
        `SELECT c.id AS character_id, t.name
           FROM characters c
           JOIN knowledge_entry_tags et ON et.entry_id = c.source_character_id
           JOIN knowledge_tags t ON t.id = et.tag_id
          WHERE c.work_id = $1
            AND c.profile_mode = 'linked'
            AND c.source_character_id IS NOT NULL
            AND t.status = 'active'
            AND (
              (t.scope = 'author' AND t.owner_id = $2 AND t.work_id IS NULL)
              OR (t.scope = 'work' AND t.work_id = $1)
            )
          ORDER BY c.id, t.name`,
        [workId, authorId]
      ),
      // 章节出场（RA-4）：未传 chapterId 时跳过查询，返回空数组
      chapterId
        ? this.dataSource.query<AppearanceRow[]>(
            `SELECT a.character_id, a.confidence
               FROM chapter_character_appearances a
               JOIN characters c ON c.id = a.character_id AND c.work_id = a.work_id
              WHERE a.work_id = $1
                AND a.chapter_id = $2
                AND a.deleted_at IS NULL
                AND c.archived_at IS NULL
                AND c.merged_into_id IS NULL
              ORDER BY a.confidence DESC, c.name_key, c.id`,
            [workId, chapterId]
          )
        : Promise.resolve([] as AppearanceRow[])
    ]);

    const aliasesById = new Map<string, CharacterAliasEntity[]>();
    for (const alias of aliasRows) {
      const list = aliasesById.get(alias.character_id) ?? [];
      list.push(alias);
      aliasesById.set(alias.character_id, list);
    }

    const profiles = await this.profileResolver.resolve(authorId, workId, characters, aliasesById);

    const relations: SubgraphRelationSource[] = [];
    const danglingRelations: SubgraphRelationSource[] = [];
    for (const relation of relationRows) {
      if (
        characterById.has(relation.source_id) &&
        characterById.has(relation.target_id)
      ) {
        relations.push(relation);
      } else {
        danglingRelations.push(relation);
      }
    }

    const relationsByCharacter = new Map<string, SubgraphRelationSource[]>();
    for (const relation of relations) {
      this.appendRelation(relationsByCharacter, relation.source_id, relation);
      if (relation.target_id !== relation.source_id) {
        this.appendRelation(relationsByCharacter, relation.target_id, relation);
      }
    }

    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const characterIdsByNode = new Map<string, string[]>();
    const nodeIdsByCharacter = new Map<string, string[]>();
    for (const owner of ownerRows) {
      if (!nodeById.has(owner.node_id) || !characterById.has(owner.character_id)) continue;
      const nodeCharacters = characterIdsByNode.get(owner.node_id) ?? [];
      nodeCharacters.push(owner.character_id);
      characterIdsByNode.set(owner.node_id, nodeCharacters);
      const characterNodes = nodeIdsByCharacter.get(owner.character_id) ?? [];
      characterNodes.push(owner.node_id);
      nodeIdsByCharacter.set(owner.character_id, characterNodes);
    }

    const tagsByCharacter = new Map<string, string[]>();
    for (const row of tagRows) {
      const tags = tagsByCharacter.get(row.character_id) ?? [];
      if (tags.length >= MAX_TAGS_PER_CHARACTER) continue;
      if (!tags.includes(row.name)) tags.push(row.name);
      tagsByCharacter.set(row.character_id, tags);
    }

    const chapterAppearances: SubgraphAppearanceSource[] = appearanceRows.map((row) => ({
      character_id: row.character_id,
      confidence: Number(row.confidence)
    }));

    return {
      work_id: workId,
      characters,
      characterById,
      profiles,
      relations,
      relationsByCharacter,
      danglingRelations,
      nodes,
      nodeById,
      characterIdsByNode,
      nodeIdsByCharacter,
      tagsByCharacter,
      chapterAppearances
    };
  }

  private appendRelation(
    index: Map<string, SubgraphRelationSource[]>,
    characterId: string,
    relation: SubgraphRelationSource
  ): void {
    const list = index.get(characterId) ?? [];
    list.push(relation);
    index.set(characterId, list);
  }
}
