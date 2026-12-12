// RA-5 T11 · 角色绑定搜索性能基准：200 角色 / 500 关系 / 1,000 出场
//
// 运行命令（PowerShell，cwd=StoryForgeAI/apps/api）：
//   pnpm --filter @storyforge/api exec tsx bench/character-binding-search.bench.ts
// 测试库环境变量（仅注释说明，代码不写死地址）：
//   DATABASE_URL=postgresql://storyforge:storyforge@127.0.0.1:54333/storyforge_test
//   NODE_ENV=test
//
// 依据：docs/02-技术与架构/角色强化设计-RA-3至RA-5.md §六「性能」；
// 任务规划 T11 门禁 G6：`cast` 查询与合并视图 P95 < 100ms。
// 幂等：固定 AUTHOR/WORK/VOLUME/CHAPTER/TYPE id，先按 work 清理再插入，可重复运行。
// 计时方式：进程内直接调用 CharacterAppearanceService.listCast 与
// CharacterProfileBindingService.getMergedProfile（不经 HTTP），预热 3 轮、计时 30 轮，
// 输出 P50 / P95 / max；两项 P95 均 ≤ 100ms 时 exit 0，否则 exit 1。
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { DataSource } from 'typeorm';
import { env } from '../src/config/env';
import { ChapterCharacterAppearanceEntity } from '../src/database/chapter-character-appearance.entity';
import { ChapterEntity } from '../src/database/chapter.entity';
import { CharacterEntity } from '../src/database/character.entity';
import { CharacterRelationEntity } from '../src/database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../src/database/character-relation-type.entity';
import { VolumeEntity } from '../src/database/volume.entity';
import { WorkCharacterBindingEntity } from '../src/database/work-character-binding.entity';
import { createDataSource } from '../src/database/data-source';
import { CharacterAppearanceService } from '../src/character/character-appearance.service';
import { CharacterProfileBindingService } from '../src/character/character-profile-binding.service';

const AUTHOR_ID = '6d7e8f9a-0b1c-4d2e-8f3a-4b5c6d7e8f9a';
const WORK_ID = '7e8f9a0b-1c2d-4e3f-9a4b-5c6d7e8f9a0b';
const VOLUME_ID = '8f9a0b1c-2d3e-4f4a-8b5c-6d7e8f9a0b1c';
const TYPE_ID = '9a0b1c2d-3e4f-4a5b-9c6d-7e8f9a0b1c2d';
const CHAPTER_IDS = [
  'a0b1c2d3-4e5f-4b6c-8d7e-8f9a0b1c2d3e',
  'b1c2d3e4-5f6a-4c7d-9e8f-9a0b1c2d3e4f',
  'c2d3e4f5-6a7b-4d8e-8f9a-0b1c2d3e4f5a',
  'd3e4f5a6-7b8c-4e9f-9a0b-1c2d3e4f5a6b',
  'e4f5a6b7-8c9d-4f0a-8b1c-2d3e4f5a6b7c'
];
const CHARACTER_TOTAL = 200;
const RELATION_TOTAL = 500;
const APPEARANCE_TOTAL = 1000;
const WARMUP_ROUNDS = 3;
const TIMED_ROUNDS = 30;
const GATE_MS = 100;
const CHUNK = 200;

const percentile = (sorted: number[], p: number) => {
  const index = Math.ceil(sorted.length * p) - 1;
  return sorted[Math.max(0, Math.min(index, sorted.length - 1))]!;
};

async function seed(dataSource: DataSource): Promise<{ characterIds: string[] }> {
  // 清理上一轮残留（子表 → 父表）
  for (const table of [
    'chapter_character_appearances',
    'character_relations',
    'work_character_bindings',
    'characters',
    'chapters',
    'volumes',
    'character_relation_types'
  ]) {
    await dataSource.query(`DELETE FROM ${table} WHERE work_id = $1`, [WORK_ID]);
  }
  await dataSource.query('DELETE FROM works WHERE id = $1', [WORK_ID]);
  await dataSource.query('DELETE FROM authors WHERE id = $1', [AUTHOR_ID]);

  await dataSource.query(
    `INSERT INTO authors (id, email, display_name, password_hash, created_at)
     VALUES ($1, $2, $3, $4, now()) ON CONFLICT (id) DO NOTHING`,
    [AUTHOR_ID, `binding-bench-${AUTHOR_ID.slice(0, 8)}@example.com`, 'Binding Bench Author', 'x']
  );
  await dataSource.query(
    `INSERT INTO works (id, author_id, title, description, created_at, updated_at)
     VALUES ($1, $2, $3, $4, now(), now()) ON CONFLICT (id) DO NOTHING`,
    [WORK_ID, AUTHOR_ID, '角色绑定性能基准作品', 'RA-5 T11 cast 与合并视图压测']
  );

  const volumeRepo = dataSource.getRepository(VolumeEntity);
  await volumeRepo.save(
    volumeRepo.create({ id: VOLUME_ID, work_id: WORK_ID, title: '基准卷', position: 1 })
  );

  const chapterRepo = dataSource.getRepository(ChapterEntity);
  await chapterRepo.save(
    CHAPTER_IDS.map((id, index) =>
      chapterRepo.create({
        id,
        work_id: WORK_ID,
        volume_id: VOLUME_ID,
        title: `基准第 ${index + 1} 章`,
        position: index + 1,
        document: { type: 'doc', content: [] } as unknown as ChapterEntity['document'],
        version: 0,
        content_hash: '0'.repeat(64)
      })
    )
  );

  const typeRepo = dataSource.getRepository(CharacterRelationTypeEntity);
  await typeRepo.save(
    typeRepo.create({
      id: TYPE_ID,
      work_id: WORK_ID,
      code: 'bench_rival',
      label: '宿敌',
      group_key: 'camp',
      group_label: '阵营',
      directed: true,
      reverse_label: null,
      is_builtin: false,
      sort_order: 1
    })
  );

  // 200 角色
  const characterRepo = dataSource.getRepository(CharacterEntity);
  const characters = Array.from({ length: CHARACTER_TOTAL }, (_, index) => {
    const no = index + 1;
    return characterRepo.create({
      id: randomUUID(),
      work_id: WORK_ID,
      name: `压测角色${no.toString().padStart(3, '0')}`,
      name_key: `bench-character-${no}`,
      personality: `第 ${no} 号角色的性格设定`,
      experience: '',
      attributes: [],
      status: 'active',
      origin: 'manual',
      version: 1
    });
  });
  for (let index = 0; index < characters.length; index += CHUNK) {
    await characterRepo.save(characters.slice(index, index + CHUNK));
  }
  const characterIds = characters.map((character) => character.id);

  // 200 条作品覆盖（合并视图走「绑定 + overrides + 实例列」路径）
  const bindingRepo = dataSource.getRepository(WorkCharacterBindingEntity);
  await bindingRepo.save(
    characterIds.map((characterId, index) =>
      bindingRepo.create({
        id: randomUUID(),
        work_id: WORK_ID,
        character_id: characterId,
        source_character_id: null,
        binding_mode: 'merged',
        overrides: {
          name: `覆盖名${index + 1}`,
          personality: `覆盖性格 ${index + 1}`,
          abilities: `覆盖能力 ${index + 1}`
        },
        previous_snapshot: null
      })
    )
  );

  // 500 条关系（同对角色不重复，valid_range 为空表示全时段生效）
  const relationRepo = dataSource.getRepository(CharacterRelationEntity);
  const relations: CharacterRelationEntity[] = [];
  const seenPairs = new Set<string>();
  for (let offset = 0; offset < CHARACTER_TOTAL && relations.length < RELATION_TOTAL; offset++) {
    for (let step = 1; step < CHARACTER_TOTAL && relations.length < RELATION_TOTAL; step += 3) {
      const sourceIndex = offset;
      const targetIndex = (offset + step) % CHARACTER_TOTAL;
      if (sourceIndex === targetIndex) continue;
      const pairKey = [characterIds[sourceIndex]!, characterIds[targetIndex]!].sort().join('|');
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);
      relations.push(
        relationRepo.create({
          id: randomUUID(),
          work_id: WORK_ID,
          source_id: characterIds[sourceIndex]!,
          target_id: characterIds[targetIndex]!,
          type_id: TYPE_ID,
          directed: true,
          pair_key: pairKey,
          label: '宿敌',
          reverse_label: null,
          color: '#b45309',
          line_style: 'solid',
          tag: '宿敌',
          origin: 'manual',
          valid_range: null
        })
      );
    }
  }
  for (let index = 0; index < relations.length; index += CHUNK) {
    await relationRepo.save(relations.slice(index, index + CHUNK));
  }

  // 1,000 条出场：5 章 × 200 角色，联合唯一键 (work_id, chapter_id, character_id)
  const appearanceRepo = dataSource.getRepository(ChapterCharacterAppearanceEntity);
  const appearances: ChapterCharacterAppearanceEntity[] = [];
  let appearanceNo = 0;
  for (const chapterId of CHAPTER_IDS) {
    for (const characterId of characterIds) {
      appearanceNo += 1;
      appearances.push(
        appearanceRepo.create({
          id: randomUUID(),
          work_id: WORK_ID,
          chapter_id: chapterId,
          character_id: characterId,
          source: 'roleMark',
          confidence: (0.6 + (appearanceNo % 5) * 0.1).toFixed(4),
          deleted_at: null
        })
      );
    }
  }
  for (let index = 0; index < appearances.length; index += CHUNK) {
    await appearanceRepo.save(appearances.slice(index, index + CHUNK));
  }

  console.log(
    `[bench] 种子完成：${characters.length} 角色 / ${relations.length} 关系 / ` +
      `${appearances.length} 出场（${CHAPTER_IDS.length} 章）`
  );
  return { characterIds };
}

function summarize(label: string, samples: number[]): boolean {
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = percentile(sorted, 0.5);
  const p95 = percentile(sorted, 0.95);
  const max = sorted[sorted.length - 1]!;
  const pass = p95 <= GATE_MS;
  console.log(
    `${label}  P50=${p50.toFixed(1)}ms  P95=${p95.toFixed(1)}ms  max=${max.toFixed(1)}ms  ` +
      `[${pass ? 'PASS' : 'FAIL'}]`
  );
  return pass;
}

async function run(): Promise<void> {
  const dataSource = createDataSource(process.env.DATABASE_URL ?? env.DATABASE_URL);
  await dataSource.initialize();
  try {
    const { characterIds } = await seed(dataSource);

    // 合并视图需开启绑定开关，走「全局 + 覆盖」读取口径
    env.CHARACTER_BINDING_V2 = true;
    const appearanceService = new CharacterAppearanceService(dataSource);
    const bindingService = new CharacterProfileBindingService(dataSource);
    const castChapterId = CHAPTER_IDS[0]!;
    const mergedCharacterId = characterIds[0]!;

    // 冒烟校验：cast 200 条、合并视图覆盖生效
    const probeCast = await appearanceService.listCast(AUTHOR_ID, WORK_ID, castChapterId);
    if (probeCast.entries.length !== CHARACTER_TOTAL) {
      console.warn(`[警告] 冒烟 cast 返回 ${probeCast.entries.length} 条（预期 ${CHARACTER_TOTAL}）`);
    }
    const probeMerged = await bindingService.getMergedProfile(AUTHOR_ID, WORK_ID, mergedCharacterId);
    if (probeMerged.merged.name !== '覆盖名1') {
      console.warn(`[警告] 合并视图未取得覆盖值：${probeMerged.merged.name}`);
    }

    for (let round = 0; round < WARMUP_ROUNDS; round++) {
      await appearanceService.listCast(AUTHOR_ID, WORK_ID, castChapterId);
      await bindingService.getMergedProfile(AUTHOR_ID, WORK_ID, mergedCharacterId);
    }

    const castSamples: number[] = [];
    const mergedSamples: number[] = [];
    for (let round = 0; round < TIMED_ROUNDS; round++) {
      const castStart = performance.now();
      await appearanceService.listCast(AUTHOR_ID, WORK_ID, castChapterId);
      castSamples.push(performance.now() - castStart);

      const mergedStart = performance.now();
      await bindingService.getMergedProfile(AUTHOR_ID, WORK_ID, mergedCharacterId);
      mergedSamples.push(performance.now() - mergedStart);
    }

    console.log(
      `\n══════════ RA-5 T11 角色绑定搜索基准（${CHARACTER_TOTAL} 角色 / ` +
        `${RELATION_TOTAL} 关系 / ${APPEARANCE_TOTAL} 出场）══════════`
    );
    const castPass = summarize('cast（单章 200 条出场）', castSamples);
    const mergedPass = summarize('合并视图（绑定 + 覆盖）  ', mergedSamples);
    const pass = castPass && mergedPass;
    console.log(
      `门禁 P95 <= ${GATE_MS}ms（预热 ${WARMUP_ROUNDS} 轮、计时 ${TIMED_ROUNDS} 轮）`
    );
    console.log(`结果：${pass ? 'PASS' : 'FAIL'}`);
    process.exitCode = pass ? 0 : 1;
  } finally {
    await dataSource.destroy();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
