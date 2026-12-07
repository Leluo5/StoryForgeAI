import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    globalSetup: ['./test/global-setup.ts'],
    include: ['src/**/*.test.ts', 'test/**/*.e2e-spec.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    // 绝大多数 src/**/*.test.ts 通过 writing-fixture 直连真实 PostgreSQL（drop + runMigrations），
    // 与 e2e 共用同一个测试库：必须串行执行，避免并发 reset/truncate 互相破坏。
    // fileParallelism: false 只保证「串行」，不保证「隔离」。
    fileParallelism: false,
    poolOptions: {
      forks: {
        // singleFork 让全部文件跑在同一进程、模块注册表只加载一次：TypeORM DataSource /
        // 实体元数据被缓存复用，runMigrations() 实际只执行一次，schema 状态跨文件稳定。
        // isolate: false 是关键——默认 true 会在每个测试文件边界重置模块图，把
        // writing-fixture 的 sharedDataSource 单例清为 undefined，导致「每文件重建
        // DataSource + 全量迁移」。
        // 历史警告：旧注释称「不能改 isolate: true，每文件重置模块图会重跑全量迁移，
        // DROP TABLE ... CASCADE 删不掉仍被列引用的 enum，撞 pg_type_typname_nsp_index」。
        // 该警告针对的是 DROP 路径（destroyTestDatabase 原走 dropWritingAndAuthTables）。
        // 现已改为 TRUNCATE（aff9d98）且 migrations 表保留、runMigrations() 为 no-op，
        // 前提已不成立，故此处显式 isolate: false 与单例跨文件复用配套。
        // 代价是内存随文件累积，靠下面抬高堆上限兜底。
        singleFork: true,
        isolate: false,
        execArgv: ['--max-old-space-size=8192']
      }
    }
  }
});
