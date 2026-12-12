// M-Rec-1 T02 一跳硬召回（详细设计 §二；技术方案 §2.2；任务规划 T02/G1）
// 职责：取 scene 角色的图谱一跳（自身 + 邻居），产出带 graph 分量的硬召回候选。
// 边界：不打分、不排序、不出路由（T03 负责装配进 pools.hard 与打分）；全部 fail-open（D02）。
// 数据来源：复用 SubgraphSourceLoader 快照（与子图注入同口径，无独立缓存层——缓存归 T03）。
// 跨作品隔离：loader 已按 work_id 收敛；linked 角色的档案条目额外按 ownGlobal/ownWork 过滤（D11）。

import { Inject, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  RECOMMEND_GRAPH_NEIGHBOR_MAX,
  RECOMMEND_GRAPH_NEIGHBOR_MIN,
  RECOMMEND_GRAPH_SCENE_SELF,
  RECOMMEND_ONE_HOP_PER_NODE,
  RECOMMEND_ONE_HOP_TOTAL,
  type RecommendDegradeReason
} from '@storyforge/contracts';
import type { CharacterEntity } from '../../database/character.entity';
import {
  SubgraphSourceLoader,
  type SubgraphRelationSource,
  type SubgraphSourceData
} from '../../character/subgraph/source-loader.service';
import { relationClassOf } from '../../character/subgraph/relation-classification';

/** 一跳硬召回候选（内存结构，T03 装配进 pools.hard，graph 借 character 通道 max 合并） */
export interface OneHopCandidate {
  /** 候选 id：linked 角色取其档案 entry id，detached 取 character id */
  id: string;
  kind: 'entry' | 'character';
  /** graph 分量 0–1：scene 自身 1.0、一跳邻居 0.75–0.9 */
  graph: number;
  /** 通过哪个出场角色到达；scene 自身时为该角色 id */
  via_character_id: string;
  via_character_name: string;
  /** 归一化关系展示文案（other / 自身 为 undefined，供理由模板用） */
  relation_type?: string;
  title: string;
  type: string;
  preview: string;
}

export interface OneHopRecallResult {
  candidates: OneHopCandidate[];
  degraded: boolean;
  reasons: RecommendDegradeReason[];
}

interface EntryRow {
  id: string;
  entry_type: string;
  title: string;
  original_text: string;
}

interface Hit {
  candidateCharId: string;
  graph: number;
  viaId: string;
  viaName: string;
  relationType?: string;
}

/** 预览截取：折叠空白后取前 200 字（与契约 recommendItemSchema.preview 上限一致） */
function previewOf(text: string | null | undefined, max = 200): string {
  return (text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

@Injectable()
export class OneHopRecallService {
  private readonly logger = new Logger(OneHopRecallService.name);
  private readonly loader: SubgraphSourceLoader;

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {
    // 与子图注入共用同一个只读快照加载器（构造仅依赖 DataSource，无需 import CharacterModule）
    this.loader = new SubgraphSourceLoader(dataSource);
  }

  /**
   * 召回 scene 角色的一跳硬候选。
   * @param sceneCharacterIds 出场角色 id（契约已校验 uuid，不在本作品内的自动忽略，D11）
   * @param options.sceneCharacterNames 精确名匹配到的角色名（按 name / name_key 解析，兜底）
   * @param options.chapterId 透传给快照加载器（与注入流水线共享，无额外成本）
   * 失败（loader / 条目查询异常）→ 空候选 + degraded + reasons=['one_hop_failed']，不抛错（D02）。
   */
  async recallOneHop(
    authorId: string,
    workId: string,
    sceneCharacterIds: string[],
    options?: { sceneCharacterNames?: string[]; chapterId?: string | null }
  ): Promise<OneHopRecallResult> {
    const names = options?.sceneCharacterNames ?? [];
    // 无出场角色：无需加载图谱，直接返回空（非失败）
    if (sceneCharacterIds.length === 0 && names.length === 0) {
      return { candidates: [], degraded: false, reasons: [] };
    }

    try {
      const source = await this.loader.load(authorId, workId, {
        chapterId: options?.chapterId ?? null
      });
      const candidates = await this.buildCandidates(authorId, workId, source, sceneCharacterIds, names);
      return { candidates, degraded: false, reasons: [] };
    } catch (error) {
      this.logger.warn(
        `[one-hop-recall] 一跳召回失败，跳过不阻断推荐：${error instanceof Error ? error.message : String(error)}`
      );
      return { candidates: [], degraded: true, reasons: ['one_hop_failed'] };
    }
  }

  private async buildCandidates(
    authorId: string,
    workId: string,
    source: SubgraphSourceData,
    sceneCharacterIds: string[],
    sceneCharacterNames: string[]
  ): Promise<OneHopCandidate[]> {
    const sceneIds = this.resolveSceneIds(source, sceneCharacterIds, sceneCharacterNames);
    if (sceneIds.length === 0) return [];

    const hits: Hit[] = [];
    const seen = new Set<string>();
    const addHit = (hit: Hit): void => {
      if (seen.has(hit.candidateCharId)) return;
      seen.add(hit.candidateCharId);
      hits.push(hit);
    };

    // 1) scene 自身：graph 1.0，先入列确保不被总上限 30 挤出（D01 一跳进前 8 的基本盘）
    for (const sceneId of sceneIds) {
      const sceneChar = source.characterById.get(sceneId);
      if (!sceneChar) continue;
      addHit({
        candidateCharId: sceneChar.id,
        graph: RECOMMEND_GRAPH_SCENE_SELF,
        viaId: sceneChar.id,
        viaName: sceneChar.name
      });
    }

    // 2) 一跳邻居：每角色取前 PER_NODE（10）条邻接关系
    for (const sceneId of sceneIds) {
      const sceneChar = source.characterById.get(sceneId);
      if (!sceneChar) continue;
      const relations = source.relationsByCharacter.get(sceneId) ?? [];
      for (const relation of relations.slice(0, RECOMMEND_ONE_HOP_PER_NODE)) {
        const neighborId = relation.source_id === sceneId ? relation.target_id : relation.source_id;
        if (neighborId === sceneId) continue; // 自环已作自身处理
        const neighbor = source.characterById.get(neighborId);
        if (!neighbor) continue;
        const signal = this.neighborSignal(relation);
        const hit: Hit = {
          candidateCharId: neighborId,
          graph: signal.graph,
          viaId: sceneChar.id,
          viaName: sceneChar.name
        };
        if (signal.relationType) hit.relationType = signal.relationType;
        addHit(hit);
      }
    }

    // 3) 总 ≤ TOTAL（30）：selves 在前，先到先得，稳定
    return this.resolveCandidates(authorId, workId, source, hits.slice(0, RECOMMEND_ONE_HOP_TOTAL));
  }

  /** scene 角色 id 解析：输入 id 过滤出本作品内的；names 按 name / name_key 精确匹配兜底 */
  private resolveSceneIds(
    source: SubgraphSourceData,
    ids: string[],
    names: string[]
  ): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    const push = (id: string): void => {
      if (source.characterById.has(id) && !seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    };
    for (const id of ids) push(id);

    if (names.length > 0) {
      const nameIndex = new Map<string, string>();
      for (const character of source.characters) {
        nameIndex.set(character.name.toLowerCase(), character.id);
        nameIndex.set(character.name_key.toLowerCase(), character.id);
      }
      for (const name of names) {
        const id = nameIndex.get(name.trim().toLowerCase());
        if (id) push(id);
      }
    }
    return result;
  }

  /** 一跳邻居 graph 与关系文案：归一化类型非 other 取高 0.9 并带文案，否则 0.75 无文案（详细设计 §2.4） */
  private neighborSignal(relation: SubgraphRelationSource): {
    graph: number;
    relationType?: string;
  } {
    const cls = relationClassOf(relation.type_code, relation.group_key);
    const meaningful = cls.relation_type !== 'other';
    // exactOptionalPropertyTypes：undefined 时省略属性，不写 relationType: undefined
    const result: { graph: number; relationType?: string } = {
      graph: meaningful ? RECOMMEND_GRAPH_NEIGHBOR_MAX : RECOMMEND_GRAPH_NEIGHBOR_MIN
    };
    if (meaningful) {
      result.relationType = relation.type_label || relation.label || cls.relation_type;
    }
    return result;
  }

  /** 命中角色 → 候选：linked 查档案条目（不可见跳过，D11），detached 用角色行 */
  private async resolveCandidates(
    authorId: string,
    workId: string,
    source: SubgraphSourceData,
    hits: Hit[]
  ): Promise<OneHopCandidate[]> {
    const linkedIds = new Set<string>();
    for (const hit of hits) {
      const char = source.characterById.get(hit.candidateCharId);
      if (char?.source_character_id) linkedIds.add(char.source_character_id);
    }
    const entryMap =
      linkedIds.size > 0 ? await this.fetchVisibleEntries(authorId, workId, [...linkedIds]) : new Map<string, EntryRow>();

    const candidates: OneHopCandidate[] = [];
    for (const hit of hits) {
      const char = source.characterById.get(hit.candidateCharId);
      if (!char) continue;
      if (char.source_character_id) {
        const entry = entryMap.get(char.source_character_id);
        if (!entry) continue; // 条目已删 / 跨作品 / 非本人：不返回（D11）
        const candidate: OneHopCandidate = {
          id: entry.id,
          kind: 'entry',
          graph: hit.graph,
          via_character_id: hit.viaId,
          via_character_name: hit.viaName,
          title: entry.title,
          type: entry.entry_type,
          preview: previewOf(entry.original_text)
        };
        if (hit.relationType) candidate.relation_type = hit.relationType;
        candidates.push(candidate);
      } else {
        const candidate: OneHopCandidate = {
          id: char.id,
          kind: 'character',
          graph: hit.graph,
          via_character_id: hit.viaId,
          via_character_name: hit.viaName,
          title: char.name,
          type: 'character',
          preview: previewOf(char.personality)
        };
        if (hit.relationType) candidate.relation_type = hit.relationType;
        candidates.push(candidate);
      }
    }
    return candidates;
  }

  /** 批量取可见档案条目：ownGlobal（本人 global）或 ownWork（本人当前作品 work 域），软删过滤 */
  private async fetchVisibleEntries(
    authorId: string,
    workId: string,
    entryIds: string[]
  ): Promise<Map<string, EntryRow>> {
    const rows = await this.dataSource.query<EntryRow[]>(
      `SELECT id, entry_type, title, original_text
         FROM knowledge_entries
        WHERE id = ANY($1::uuid[])
          AND deleted_at IS NULL
          AND owner_id = $2
          AND (library_scope = 'global' OR (library_scope = 'work' AND work_id = $3))`,
      [entryIds, authorId, workId]
    );
    return new Map(rows.map((row) => [row.id, row]));
  }
}
