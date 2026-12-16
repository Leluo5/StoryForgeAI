import { describe, expect, it } from 'vitest';
import {
  CHARACTER_ARC_DEFAULT_STAGE_NAMES,
  characterArcCheckupResponseSchema,
  characterArcSchema,
  characterArcStageInputSchema,
  createCharacterArcRequestSchema,
  plotNodeCharacterProgressResponseSchema,
  replaceCharacterArcStagesRequestSchema,
  updateCharacterArcRequestSchema
} from './character-arc';
import { characterGrowthEventSchema } from './character';
import { characterImportFileSchema } from './character-portability';

// M3c-6 T14 角色弧光契约（角色弧光绑定设计 §5.1 / §10 A-01–A-15）。

const stage = (position: number, name = `阶段${position}`) => ({
  id: crypto.randomUUID(),
  name,
  position,
  description: ''
});
const stages = (count: number) => Array.from({ length: count }, (_, index) => stage(index + 1));

const arc = {
  id: crypto.randomUUID(),
  character_id: crypto.randomUUID(),
  name: '林远·从复仇到守护',
  description: '',
  status: 'active' as const,
  stages: stages(5),
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString()
};

describe('characterArcSchema', () => {
  it('默认五阶段模板名称与设计 §6.1 一致', () => {
    expect([...CHARACTER_ARC_DEFAULT_STAGE_NAMES]).toEqual(['起点', '转折', '低谷', '觉醒', '终局']);
  });

  it('接受 5 阶段弧光并保留阶段顺序与描述', () => {
    const parsed = characterArcSchema.parse(arc);
    expect(parsed.stages).toHaveLength(5);
    expect(parsed.stages[0]?.position).toBe(1);
  });

  it('阶段数量 3–7 以外拒绝（A-01 / A-11 边界）', () => {
    expect(characterArcSchema.safeParse({ ...arc, stages: stages(2) }).success).toBe(false);
    expect(characterArcSchema.safeParse({ ...arc, stages: stages(8) }).success).toBe(false);
    expect(characterArcSchema.safeParse({ ...arc, stages: stages(3) }).success).toBe(true);
    expect(characterArcSchema.safeParse({ ...arc, stages: stages(7) }).success).toBe(true);
  });

  it('status 只接受 active / archived', () => {
    expect(characterArcSchema.safeParse({ ...arc, status: 'merged' }).success).toBe(false);
  });
});

describe('createCharacterArcRequestSchema', () => {
  it('阶段可省略（服务端默认五阶段）', () => {
    const parsed = createCharacterArcRequestSchema.parse({ name: '主弧光' });
    expect(parsed.stages).toBeUndefined();
    expect(parsed.description).toBe('');
  });

  it('阶段输入可带 id 复用现有阶段', () => {
    const inputStage = { id: crypto.randomUUID(), name: '起点', description: '' };
    expect(characterArcStageInputSchema.parse(inputStage)).toEqual(inputStage);
    expect(
      createCharacterArcRequestSchema.safeParse({
        name: '主弧光',
        stages: [inputStage, { name: '转折' }, { name: '终局' }]
      }).success
    ).toBe(true);
  });

  it('阶段少于 3 个拒绝', () => {
    expect(createCharacterArcRequestSchema.safeParse({ name: '主弧光', stages: [{ name: '起点' }] }).success).toBe(false);
  });
});

describe('updateCharacterArcRequestSchema / replaceCharacterArcStagesRequestSchema', () => {
  it('只允许归档状态，且空补丁被拒绝', () => {
    expect(updateCharacterArcRequestSchema.safeParse({ status: 'archived' }).success).toBe(true);
    expect(updateCharacterArcRequestSchema.safeParse({ status: 'active' }).success).toBe(false);
    expect(updateCharacterArcRequestSchema.safeParse({}).success).toBe(false);
    expect(updateCharacterArcRequestSchema.safeParse({ name: '新名称' }).success).toBe(true);
  });

  it('替换阶段列表要求 3–7 个（A-11 交换顺序）', () => {
    const list = stages(5).map((item) => ({ id: item.id, name: item.name, description: '' }));
    expect(replaceCharacterArcStagesRequestSchema.safeParse({ stages: list }).success).toBe(true);
    const swapped = [list[1]!, list[0]!, ...list.slice(2)];
    expect(replaceCharacterArcStagesRequestSchema.parse({ stages: swapped }).stages[0]?.id).toBe(list[1]!.id);
    expect(replaceCharacterArcStagesRequestSchema.safeParse({ stages: list.slice(0, 2) }).success).toBe(false);
  });
});

describe('characterGrowthEventSchema 弧光绑定字段', () => {
  it('缺省与显式 null 均可（旧客户端兼容）', () => {
    const base = {
      id: crypto.randomUUID(),
      work_id: crypto.randomUUID(),
      character_id: crypto.randomUUID(),
      title: '觉醒',
      content: '',
      event_time: null,
      plot_node_id: null,
      plot_node_title: null,
      chapter_id: null,
      status: 'active' as const,
      archived_at: null,
      origin: 'manual' as const,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
    expect(characterGrowthEventSchema.parse(base).arc_stage_id).toBeUndefined();
    expect(characterGrowthEventSchema.parse({ ...base, arc_stage_id: null }).arc_stage_id).toBeNull();
    expect(
      characterGrowthEventSchema.parse({ ...base, arc_stage_id: crypto.randomUUID() }).arc_stage_id
    ).toBeTruthy();
  });
});

describe('characterArcCheckupResponseSchema', () => {
  it('接受 A-01–A-05 问题与汇总', () => {
    const parsed = characterArcCheckupResponseSchema.parse({
      issues: [
        {
          code: 'A-02',
          severity: 'error',
          character_id: crypto.randomUUID(),
          arc_id: crypto.randomUUID(),
          stage_id: crypto.randomUUID(),
          event_id: crypto.randomUUID(),
          message: '阶段倒置'
        }
      ],
      summary: { total: 1, errors: 1, warnings: 0, infos: 0 }
    });
    expect(parsed.summary.errors).toBe(1);
  });
});

describe('plotNodeCharacterProgressResponseSchema', () => {
  it('节点反查条目字段齐全', () => {
    const parsed = plotNodeCharacterProgressResponseSchema.parse({
      items: [
        {
          character_id: crypto.randomUUID(),
          character_name: '林远',
          arc_id: crypto.randomUUID(),
          stage_id: crypto.randomUUID(),
          stage_name: '觉醒',
          stage_position: 4,
          event_id: crypto.randomUUID(),
          event_title: '雨夜觉醒'
        }
      ]
    });
    expect(parsed.items[0]?.stage_position).toBe(4);
  });
});

describe('角色可移植包弧光扩展（A-10 / A-13）', () => {
  const baseFile = {
    schema_version: 3 as const,
    work: { id: crypto.randomUUID(), title: '弧光作品' },
    characters: [
      {
        local_id: 'chr_0',
        name: '林远',
        identity: null,
        age: null,
        gender: null,
        personality: '',
        experience: '',
        country_region: null,
        faith: null,
        faction: null,
        race: null,
        occupation: null,
        age_band: null,
        attributes: [],
        profile_mode: 'detached' as const,
        profile_overrides: {},
        profile_snapshot: {}
      }
    ],
    relation_types: [],
    relations: [],
    arcs: [
      {
        character_local_id: 'chr_0',
        name: '主弧光',
        stages: [
          { local_id: 'stg_0', name: '起点', position: 1 },
          { local_id: 'stg_1', name: '转折', position: 2 },
          { local_id: 'stg_2', name: '终局', position: 3 }
        ]
      }
    ],
    growth_events: [
      {
        character_local_id: 'chr_0',
        title: '觉醒',
        arc_stage_local_id: 'stg_1'
      }
    ]
  };

  it('接受弧光、阶段与事件绑定', () => {
    const parsed = characterImportFileSchema.parse(baseFile);
    expect(parsed.arcs?.[0]?.stages).toHaveLength(3);
    expect(parsed.growth_events[0]?.arc_stage_local_id).toBe('stg_1');
  });

  it('缺省 arcs 时按无弧光处理（旧包兼容）', () => {
    const { arcs, ...legacy } = baseFile;
    void arcs;
    expect(characterImportFileSchema.parse(legacy).arcs).toBeUndefined();
  });

  it('阶段 local_id 重复被拒绝', () => {
    const file = {
      ...baseFile,
      arcs: [
        {
          character_local_id: 'chr_0',
          name: '主弧光',
          stages: [
            { local_id: 'stg_0', name: '起点', position: 1 },
            { local_id: 'stg_0', name: '转折', position: 2 },
            { local_id: 'stg_2', name: '终局', position: 3 }
          ]
        }
      ]
    };
    expect(characterImportFileSchema.safeParse(file).success).toBe(false);
  });

  it('弧光引用不存在的角色被拒绝', () => {
    const file = {
      ...baseFile,
      arcs: [{ ...baseFile.arcs[0]!, character_local_id: 'chr_missing' }]
    };
    expect(characterImportFileSchema.safeParse(file).success).toBe(false);
  });
});
