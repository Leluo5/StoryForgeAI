import { randomUUID } from 'node:crypto';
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

// 连接不再在文件级销毁：配合 vitest.config.ts 的 isolate: false，模块注册表跨文件存活，
// sharedDataSource 单例得以真正跨文件复用，避免每个文件重建 DataSource + runMigrations。
// 若需强制重建（如手动调试），置 sharedDataSource = undefined 即可。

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
  // 数据由下一个 createWritingFixture 的 TRUNCATE 统一清除；共享连接跨文件复用（isolate: false）。
  // 这里不再执行 DELETE：部分用例调用时未 await，DELETE 会与下一个用例的 TRUNCATE 抢锁导致 deadlock。
  void fixture;
}
