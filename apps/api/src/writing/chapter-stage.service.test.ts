import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterStageService } from './chapter-stage.service';
import { ChapterNavigationService } from './chapter-navigation.service';
import { AuditService } from '../revision/audit.service';
import { ChapterEntity } from '../database/chapter.entity';
import { env } from '../config/env';

let fixture: WritingFixture;
let stage: ChapterStageService;
let navigation: ChapterNavigationService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  const audit = new AuditService(fixture.dataSource);
  stage = new ChapterStageService(fixture.dataSource, audit);
  navigation = new ChapterNavigationService(fixture.dataSource, stage);
});

afterEach(async () => {
  env.CHAPTER_STAGE_PIPELINE = false;
  await destroyWritingFixture(fixture);
});

async function stageOf(chapterId: string): Promise<string> {
  const chapter = await fixture.dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: chapterId });
  return chapter.stage;
}

describe('ChapterStageService (W19 T05, real PostgreSQL)', () => {
  it('moves forward one step, stamps stage_updated_at and records audit', async () => {
    const result = await stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'revising' });
    expect(result.previous_stage).toBe('draft');
    expect(result.stage).toBe('revising');
    expect(result.reverted).toBe(false);
    expect(Number.isNaN(Date.parse(result.stage_updated_at))).toBe(false);
    expect(await stageOf(fixture.chapterId)).toBe('revising');

    const logs = (await fixture.dataSource.query(
      `SELECT action, target_id, detail FROM audit_logs WHERE action = 'chapter_stage_change' AND target_id = $1`,
      [fixture.chapterId]
    )) as Array<{ action: string; target_id: string; detail: Record<string, unknown> }>;
    expect(logs).toHaveLength(1);
    expect(logs[0]?.detail).toMatchObject({ from: 'draft', to: 'revising', reverted: false, work_id: fixture.workId });
  });

  it('rejects publishing from draft and skipping pending_publish, without writing audit', async () => {
    await expect(
      stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'published' })
    ).rejects.toMatchObject({ status: 409, response: { code: 'ILLEGAL_STAGE_TRANSITION' } });
    expect(await stageOf(fixture.chapterId)).toBe('draft');

    await stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'revising' });
    await expect(
      stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'published' })
    ).rejects.toMatchObject({ status: 409 });
    const logs = (await fixture.dataSource.query(
      `SELECT count(*)::int AS total FROM audit_logs WHERE action = 'chapter_stage_change'`
    )) as Array<{ total: number }>;
    expect(logs[0]?.total).toBe(1);
  });

  it('allows unpublishing only back to pending_publish and marks it reverted', async () => {
    await stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'revising' });
    await stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'pending_publish' });
    const published = await stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'published' });
    expect(published.stage).toBe('published');

    const unpublish = await stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, {
      stage: 'pending_publish',
      reason: '撤回发布'
    });
    expect(unpublish.reverted).toBe(true);
    const logs = (await fixture.dataSource.query(
      `SELECT detail FROM audit_logs WHERE action = 'chapter_stage_change' AND detail->>'to' = 'pending_publish' AND detail->>'reverted' = 'true'`
    )) as Array<{ detail: Record<string, unknown> }>;
    expect(logs[0]?.detail.reason).toBe('撤回发布');

    await expect(
      stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'draft' })
    ).resolves.toMatchObject({ stage: 'draft', reverted: true });
  });

  it('is idempotent for the same stage and rejects foreign authors', async () => {
    const first = await stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'revising' });
    const again = await stage.transition(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'revising' });
    expect(again.previous_stage).toBe('revising');
    expect(again.stage_updated_at).toBe(first.stage_updated_at);
    await expect(
      stage.transition(fixture.otherAuthorId, fixture.workId, fixture.chapterId, { stage: 'revising' })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      stage.transition(fixture.authorId, fixture.workId, randomUUID(), { stage: 'revising' })
    ).rejects.toMatchObject({ status: 404 });
  });

  it('routes meta stage writes through the pipeline only when the switch is on', async () => {
    await expect(
      navigation.updateMeta(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'published' })
    ).resolves.toMatchObject({ stage: 'published' });

    env.CHAPTER_STAGE_PIPELINE = true;
    await fixture.dataSource.getRepository(ChapterEntity).update({ id: fixture.chapterId }, { stage: 'draft' });
    await expect(
      navigation.updateMeta(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'published' })
    ).rejects.toMatchObject({ status: 409 });
    const ok = await navigation.updateMeta(fixture.authorId, fixture.workId, fixture.chapterId, { stage: 'revising' });
    expect(ok.stage).toBe('revising');
    expect(ok.stage_updated_at).not.toBeNull();
  });
});
