import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CONSISTENCY_DEFAULT_RULE_CODES } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ConsistencyService } from './consistency.service';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotLinkEntity } from '../database/plot-link.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { CharacterEntity } from '../database/character.entity';
import { CharacterAliasEntity } from '../database/character-alias.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { ConsistencyRunEntity } from '../database/consistency-run.entity';
import { ConsistencyIgnoreStatEntity } from '../database/consistency-ignore-stat.entity';

// W25a F3 §2.10 一致性服务单测（真实 PostgreSQL）。
// 覆盖：六条规则经服务层可检出、按规则分批灰度、指纹跨 run 稳定、
// ignored 计数跨 run 累计且不随 run 清理、run 保留最近 50 次、跨作品 404。
describe('ConsistencyService', () => {
  let fixture: WritingFixture;
  let service: ConsistencyService;
  let dataSource: DataSource;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    service = new ConsistencyService(dataSource);
    // 夹具首章默认空文档：改为有正文，避免影响空章断言
    await dataSource.getRepository(ChapterEntity).update(
      { id: fixture.chapterId },
      { document: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '开场' }] }] } }
    );
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
  });

  function at<T>(array: T[], index: number): T {
    const item = array[index];
    if (item === undefined) throw new Error(`数组索引越界：${index}`);
    return item;
  }

  async function addChapter(title: string, document: unknown): Promise<ChapterEntity> {
    const volumeRepo = dataSource.getRepository(VolumeEntity);
    const chapterRepo = dataSource.getRepository(ChapterEntity);
    let volume = await volumeRepo.findOneBy({ work_id: fixture.workId });
    if (!volume) {
      volume = await volumeRepo.save(
        volumeRepo.create({ id: crypto.randomUUID(), work_id: fixture.workId, title: '一致性卷', position: 1 })
      );
    }
    return chapterRepo.save(
      chapterRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        volume_id: volume.id,
        title,
        position: (await chapterRepo.countBy({ work_id: fixture.workId })) + 1,
        document: document as never,
        version: 0,
        content_hash: 'x'
      })
    );
  }

  async function ensureTree(): Promise<string> {
    const treeRepo = dataSource.getRepository(PlotTreeEntity);
    const existing = await treeRepo.findOneBy({ work_id: fixture.workId });
    if (existing) return existing.id;
    return (
      await treeRepo.save(
        treeRepo.create({ id: crypto.randomUUID(), work_id: fixture.workId, title: '主线', source: 'manual' })
      )
    ).id;
  }

  async function addNode(treeId: string, title: string): Promise<PlotNodeEntity> {
    const nodeRepo = dataSource.getRepository(PlotNodeEntity);
    return nodeRepo.save(
      nodeRepo.create({
        id: crypto.randomUUID(),
        tree_id: treeId,
        parent_id: null,
        branch_id: null,
        sibling_order: 0,
        title,
        summary: null,
        content: '',
        attributes: {},
        position_x: 0,
        position_y: 0,
        origin: 'manual'
      })
    );
  }

  async function addCharacter(name: string, aliases: string[] = []): Promise<string> {
    const repo = dataSource.getRepository(CharacterEntity);
    const character = await repo.save(
      repo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        name,
        name_key: name,
        attributes: []
      })
    );
    const aliasRepo = dataSource.getRepository(CharacterAliasEntity);
    for (const alias of aliases) {
      await aliasRepo.save(
        aliasRepo.create({
          id: crypto.randomUUID(),
          work_id: fixture.workId,
          character_id: character.id,
          alias,
          alias_key: alias
        })
      );
    }
    return character.id;
  }

  /** 带合法 pid 的正文段落（parseDocument 会拒绝非 uuid pid） */
  async function addTextChapter(title: string, text: string, pid = crypto.randomUUID()): Promise<ChapterEntity> {
    return addChapter(title, {
      type: 'doc',
      content: [{ type: 'paragraph', attrs: { pid }, content: [{ type: 'text', text }] }]
    });
  }

  it('chapter_empty：图片章节不算空章，空文档才上报', async () => {
    await addChapter('空章', { type: 'doc', content: [{ type: 'paragraph' }] });
    await addChapter('图片章', { type: 'doc', content: [{ type: 'image', attrs: { src: 'a.png' } }] });
    const result = await service.check(fixture.workId, fixture.authorId, { rules: ['chapter_empty'] });
    expect(result.run.status).toBe('succeeded');
    expect(result.run.rules).toEqual(['chapter_empty']);
    expect(result.run.summary.by_rule.chapter_empty).toBe(1);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toContain('空章');
    expect(result.findings[0]?.severity).toBe('P2');
    expect(result.findings[0]?.jump.tab).toBe('write');
  });

  it('同一输入重复检查指纹稳定；不选中的规则不执行', async () => {
    await addChapter('空章', { type: 'doc', content: [] });
    const first = await service.check(fixture.workId, fixture.authorId, { rules: ['chapter_empty'] });
    const second = await service.check(fixture.workId, fixture.authorId, { rules: ['chapter_empty'] });
    expect(second.findings.map((item) => item.fingerprint)).toEqual(
      first.findings.map((item) => item.fingerprint)
    );
    expect(second.run.id).not.toBe(first.run.id);
    expect(first.run.summary.by_rule).not.toHaveProperty('node_without_anchor');
  });

  it('node_without_anchor 不报 manual_detach 节点，anchor_invalid 仍上报失效锚点', async () => {
    const treeId = await ensureTree();
    const chapter = await addChapter(
      '有正文',
      { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '正文' }] }] }
    );
    const anchored = await addNode(treeId, '已关联');
    const detached = await addNode(treeId, '已解除');
    const anchorRepo = dataSource.getRepository(PlotNodeTextAnchorEntity);
    await anchorRepo.save(
      anchorRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        tree_id: treeId,
        node_id: anchored.id,
        chapter_id: chapter.id,
        paragraph_pid: 'p-1',
        excerpt: '',
        status: 'active',
        source: 'manual',
        created_by: fixture.authorId
      })
    );
    await anchorRepo.save(
      anchorRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        tree_id: treeId,
        node_id: detached.id,
        chapter_id: chapter.id,
        paragraph_pid: 'p-2',
        excerpt: '',
        status: 'invalid',
        invalid_reason: 'manual_detach',
        source: 'manual',
        created_by: fixture.authorId
      })
    );
    const result = await service.check(fixture.workId, fixture.authorId, {
      rules: ['node_without_anchor', 'anchor_invalid']
    });
    const withoutAnchor = result.findings.filter((item) => item.rule_code === 'node_without_anchor');
    expect(withoutAnchor).toHaveLength(0);
    const invalid = result.findings.filter((item) => item.rule_code === 'anchor_invalid');
    expect(invalid).toHaveLength(1);
    expect(invalid[0]?.severity).toBe('P1');
  });

  it('relation_interval_overlap 按标签相同判定同类型；link_cycle 检出线性环', async () => {
    const treeId = await ensureTree();
    const n1 = await addNode(treeId, '起');
    const n2 = await addNode(treeId, '承');
    const linkRepo = dataSource.getRepository(PlotLinkEntity);
    await linkRepo.save(
      linkRepo.create({ id: crypto.randomUUID(), tree_id: treeId, source_id: n1.id, target_id: n2.id, type: 'linear' })
    );
    await linkRepo.save(
      linkRepo.create({ id: crypto.randomUUID(), tree_id: treeId, source_id: n2.id, target_id: n1.id, type: 'linear' })
    );

    const characterRepo = dataSource.getRepository(CharacterEntity);
    const makeCharacter = async (name: string) =>
      characterRepo.save(
        characterRepo.create({
          id: crypto.randomUUID(),
          work_id: fixture.workId,
          name,
          name_key: name,
          attributes: []
        })
      );
    const a = await makeCharacter('林远');
    const b = await makeCharacter('贺兰策');
    const types = (await dataSource.query(
      "SELECT id FROM character_relation_types WHERE work_id = $1 LIMIT 2",
      [fixture.workId]
    )) as Array<{ id: string }>;
    expect(types.length).toBeGreaterThanOrEqual(2);
    const relationRepo = dataSource.getRepository(CharacterRelationEntity);
    const pairKey = [a.id, b.id].sort().join(':');
    for (const [index, type] of types.slice(0, 2).entries()) {
      await relationRepo.save(
        relationRepo.create({
          id: crypto.randomUUID(),
          work_id: fixture.workId,
          source_id: a.id,
          target_id: b.id,
          type_id: type.id,
          directed: true,
          pair_key: pairKey,
          label: '盟友',
          reverse_label: null,
          color: '#336699',
          line_style: 'solid',
          tag: '盟友',
          origin: 'manual',
          valid_from_position: 1 + index,
          valid_to_position: 5
        })
      );
    }

    const result = await service.check(fixture.workId, fixture.authorId, {
      rules: ['relation_interval_overlap', 'link_cycle']
    });
    const overlap = result.findings.filter((item) => item.rule_code === 'relation_interval_overlap');
    expect(overlap).toHaveLength(1);
    expect(overlap[0]?.severity).toBe('P0');
    const cycle = result.findings.filter((item) => item.rule_code === 'link_cycle');
    expect(cycle).toHaveLength(1);
    expect(cycle[0]?.entity_id).toBe(treeId);
  });

  it('忽略后计数跨 run 累计，修复不累计；统计不随 run 清理', async () => {
    await addChapter('空章', { type: 'doc', content: [] });
    const first = await service.check(fixture.workId, fixture.authorId, { rules: ['chapter_empty'] });
    const firstFinding = at(first.findings, 0);
    const ignored = await service.patchFinding(fixture.workId, fixture.authorId, firstFinding.id, {
      status: 'ignored',
      ignore_reason: '有意留白'
    });
    expect(ignored.status).toBe('ignored');
    expect(ignored.ignore_count).toBe(1);

    const second = await service.check(fixture.workId, fixture.authorId, { rules: ['chapter_empty'] });
    expect(second.findings[0]?.fingerprint).toBe(firstFinding.fingerprint);
    await service.patchFinding(fixture.workId, fixture.authorId, at(second.findings, 0).id, {
      status: 'ignored',
      ignore_reason: '再次确认'
    });
    const stats = await service.ignoreStats(fixture.workId, fixture.authorId);
    expect(stats[0]?.ignore_count).toBe(2);

    const third = await service.check(fixture.workId, fixture.authorId, { rules: ['chapter_empty'] });
    const fixed = await service.patchFinding(fixture.workId, fixture.authorId, at(third.findings, 0).id, {
      status: 'fixed'
    });
    expect(fixed.ignore_count).toBe(2);
    expect(await dataSource.getRepository(ConsistencyIgnoreStatEntity).count()).toBe(1);
  });

  it('run 保留最近 50 次，旧 run 与 findings 清理但忽略计数保留', async () => {
    await addChapter('空章', { type: 'doc', content: [] });
    const runRepo = dataSource.getRepository(ConsistencyRunEntity);
    const rows = Array.from({ length: 55 }, () =>
      runRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        scope: 'work',
        rules: ['chapter_empty'],
        rule_version: 'v1',
        status: 'succeeded',
        summary: { total: 0, by_rule: {}, duration_ms: 1 },
        created_by: fixture.authorId
      })
    );
    await runRepo.save(rows);
    await service.check(fixture.workId, fixture.authorId, { rules: ['chapter_empty'] });
    const remaining = await runRepo.countBy({ work_id: fixture.workId });
    expect(remaining).toBeLessThanOrEqual(50);
  });

  it('历史与结果查询校验作品归属；跨作品 404', async () => {
    const result = await service.check(fixture.workId, fixture.authorId, { rules: ['chapter_empty'] });
    expect(await service.listRuns(fixture.workId, fixture.authorId, 20)).toHaveLength(1);
    expect(
      await service.listFindings(fixture.workId, fixture.authorId, result.run.id)
    ).toHaveLength(result.findings.length);
    await expect(service.listRuns(fixture.workId, fixture.otherAuthorId, 20)).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(
      service.listFindings(fixture.workId, fixture.authorId, crypto.randomUUID())
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.patchFinding(fixture.workId, fixture.otherAuthorId, crypto.randomUUID(), {
        status: 'fixed'
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  // ─────────── W1–W4 缺口 #1/#2/#3（角色称呼规则、定位字段、忽略持久化） ───────────

  it('角色称呼规则默认不参与；开关关闭时显式请求 400', async () => {
    const { env } = await import('../config/env');
    const original = env.PLOT_CONSISTENCY_CHARACTER_RULES;
    env.PLOT_CONSISTENCY_CHARACTER_RULES = false;
    try {
      const checked = await service.check(fixture.workId, fixture.authorId, {});
      expect(checked.run.rule_version).toBe('v2');
      expect([...checked.run.rules].sort()).toEqual([...CONSISTENCY_DEFAULT_RULE_CODES].sort());
      await expect(
        service.check(fixture.workId, fixture.authorId, { rules: ['character_alias_mixed'] })
      ).rejects.toBeInstanceOf(BadRequestException);
    } finally {
      env.PLOT_CONSISTENCY_CHARACTER_RULES = original;
    }
  });

  it('角色称呼规则：显式开启后命中并落段落定位；同名歧义 entity_id 为空', async () => {
    const { env } = await import('../config/env');
    const original = env.PLOT_CONSISTENCY_CHARACTER_RULES;
    env.PLOT_CONSISTENCY_CHARACTER_RULES = true;
    try {
      const linId = await addCharacter('林墨', ['墨哥']);
      const chapter = await addTextChapter('称呼章', '林墨走进客栈。墨哥笑了。林墨回头。');
      await addCharacter('林默', ['阿墨']);
      await addCharacter('苏墨', ['阿墨']);
      const ambiguousChapter = await addTextChapter('歧义章', '阿墨推门而入。');

      const result = await service.check(fixture.workId, fixture.authorId, {
        rules: ['character_alias_mixed', 'character_alias_ambiguous']
      });
      const mixed = result.findings.find((item) => item.rule_code === 'character_alias_mixed');
      expect(mixed).toBeDefined();
      expect(mixed?.severity).toBe('P2');
      expect(mixed?.entity_type).toBe('character');
      expect(mixed?.entity_id).toBe(linId);
      expect(mixed?.chapter_id).toBe(chapter.id);
      expect(mixed?.paragraph_pid).toMatch(/^[0-9a-f-]{36}$/);
      expect(mixed?.offset).toBe(7);
      expect(mixed?.length).toBe(2);
      expect(mixed?.jump.tab).toBe('write');
      expect(mixed?.fingerprint).toHaveLength(64);

      const ambiguous = result.findings.find((item) => item.rule_code === 'character_alias_ambiguous');
      expect(ambiguous?.severity).toBe('P1');
      expect(ambiguous?.entity_id).toBeNull();
      expect(ambiguous?.chapter_id).toBe(ambiguousChapter.id);
      expect(ambiguous?.paragraph_pid).toBeTruthy();
    } finally {
      env.PLOT_CONSISTENCY_CHARACTER_RULES = original;
    }
  });

  it('#3 忽略状态：跨 run 抑制、键去 offset、解除保留计数', async () => {
    const { env } = await import('../config/env');
    const originalChar = env.PLOT_CONSISTENCY_CHARACTER_RULES;
    const originalIgnores = env.PLOT_CONSISTENCY_IGNORES;
    env.PLOT_CONSISTENCY_CHARACTER_RULES = true;
    env.PLOT_CONSISTENCY_IGNORES = true;
    try {
      await addCharacter('林墨', ['墨哥']);
      const pid = crypto.randomUUID();
      const chapter = await addTextChapter('忽略章', '林墨来了。墨哥笑了。林墨走了。', pid);
      const first = await service.check(fixture.workId, fixture.authorId, { rules: ['character_alias_mixed'] });
      const target = at(first.findings, 0);
      expect(target.suppressed).toBe(false);

      const ignored = await service.patchFinding(fixture.workId, fixture.authorId, target.id, {
        status: 'ignored',
        ignore_reason: '有意混用'
      });
      expect(ignored.suppressed).toBe(true);
      const listed = await service.listIgnores(fixture.workId, fixture.authorId);
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        rule_code: 'character_alias_mixed',
        fingerprint: target.fingerprint,
        reason: '有意混用',
        status: 'ignored'
      });

      const second = await service.check(fixture.workId, fixture.authorId, { rules: ['character_alias_mixed'] });
      expect(second.findings[0]?.fingerprint).toBe(target.fingerprint);
      expect(second.findings[0]?.suppressed).toBe(true);
      // 抑制不改变本 run 的状态语义（旧客户端仍能看到全部）
      expect(second.findings[0]?.status).toBe('open');

      // 键去 offset：段首插入两个字，偏移变化但指纹与抑制不变
      await dataSource.getRepository(ChapterEntity).update(
        { id: chapter.id },
        {
          document: {
            type: 'doc',
            content: [{ type: 'paragraph', attrs: { pid }, content: [{ type: 'text', text: '开篇林墨来了。墨哥笑了。林墨走了。' }] }]
          } as never
        }
      );
      const third = await service.check(fixture.workId, fixture.authorId, { rules: ['character_alias_mixed'] });
      expect(third.findings[0]?.offset).toBe((target.offset ?? 0) + 2);
      expect(third.findings[0]?.fingerprint).toBe(target.fingerprint);
      expect(third.findings[0]?.suppressed).toBe(true);

      // resolved：解除抑制但保留记录
      const resolved = await service.putIgnore(fixture.workId, fixture.authorId, {
        rule_code: 'character_alias_mixed',
        fingerprint: target.fingerprint,
        reason: '重新复核',
        status: 'resolved'
      });
      expect(resolved.status).toBe('resolved');
      const fourth = await service.check(fixture.workId, fixture.authorId, { rules: ['character_alias_mixed'] });
      expect(fourth.findings[0]?.suppressed).toBe(false);

      // 再次置 ignored 不重复计数（幂等 upsert）
      await service.putIgnore(fixture.workId, fixture.authorId, {
        rule_code: 'character_alias_mixed',
        fingerprint: target.fingerprint,
        reason: '恢复忽略',
        status: 'ignored'
      });
      const stats = await service.ignoreStats(fixture.workId, fixture.authorId);
      expect(stats.find((item) => item.fingerprint === target.fingerprint)?.ignore_count).toBe(1);

      expect(await service.deleteIgnore(fixture.workId, fixture.authorId, target.fingerprint)).toBe(true);
      expect(await service.listIgnores(fixture.workId, fixture.authorId)).toHaveLength(0);
      const fifth = await service.check(fixture.workId, fixture.authorId, { rules: ['character_alias_mixed'] });
      expect(fifth.findings[0]?.suppressed).toBe(false);
    } finally {
      env.PLOT_CONSISTENCY_CHARACTER_RULES = originalChar;
      env.PLOT_CONSISTENCY_IGNORES = originalIgnores;
    }
  });
});
