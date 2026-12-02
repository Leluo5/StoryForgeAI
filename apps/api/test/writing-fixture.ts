import { randomUUID } from 'node:crypto';
import { afterAll } from 'vitest';
import type { DataSource } from 'typeorm';
import { createDataSource } from '../src/database/data-source';
import { AuthorEntity } from '../src/database/author.entity';
import { ChapterEntity } from '../src/database/chapter.entity';
import { WorkService } from '../src/writing/work.service';
import { clearAuthTables, testDatabaseUrl } from './test-database';

export interface WritingFixture {
  dataSource: DataSource;
  authorId: string;
  otherAuthorId: string;
  workId: string;
  volumeId: string;
  chapterId: string;
  clientId: string;
}

// 同一测试文件内复用连接：仅首次创建时建连并确认 schema（空库自动迁移），
// 后续用例只做 TRUNCATE，避免每个用例重复建连与迁移检查。
let sharedDataSource: DataSource | undefined;

async function getSharedDataSource(): Promise<DataSource> {
  if (!sharedDataSource || !sharedDataSource.isInitialized) {
    const dataSource = createDataSource(testDatabaseUrl());
    await dataSource.initialize();
    await dataSource.runMigrations();
    sharedDataSource = dataSource;
  }
  return sharedDataSource;
}

// 连接在测试文件结束时统一释放；destroyWritingFixture 只清数据、不销毁共享连接。
afterAll(async () => {
  if (sharedDataSource?.isInitialized) {
    await sharedDataSource.destroy();
    sharedDataSource = undefined;
  }
});

export async function createWritingFixture(): Promise<WritingFixture> {
  const testDataSource = await getSharedDataSource();
  await clearAuthTables(testDataSource);
  const authors = testDataSource.getRepository(AuthorEntity);
  const author = await authors.save(authors.create({
    id: randomUUID(),
    email: `m1-${randomUUID()}@example.com`,
    display_name: 'M1 Author',
    password_hash: 'not-used-by-writing-tests'
  }));
  const other = await authors.save(authors.create({
    id: randomUUID(),
    email: `m1-${randomUUID()}@example.com`,
    display_name: 'Other Author',
    password_hash: 'not-used-by-writing-tests'
  }));
  const created = await new WorkService(testDataSource).create(author.id, {
    title: '夹具作品', description: '真实数据库测试'
  });
  const dataSource = testDataSource;
  const workId = created.work.id;
  const chapterId = created.first_chapter_id;
  const chapter = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: chapterId });
  return {
    dataSource,
    authorId: author.id,
    otherAuthorId: other.id,
    workId,
    volumeId: chapter.volume_id,
    chapterId,
    clientId: randomUUID()
  };
}

export async function destroyWritingFixture(fixture: WritingFixture): Promise<void> {
  // 数据由下一个 createWritingFixture 的 TRUNCATE 统一清除，共享连接由文件级 afterAll 释放。
  // 这里不再执行 DELETE：部分用例调用时未 await，DELETE 会与下一个用例的 TRUNCATE 抢锁导致 deadlock。
  void fixture;
}
