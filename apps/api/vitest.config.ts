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
        // 不能改 isolate: true——每文件重置模块图会重跑全量迁移，DROP TABLE ... CASCADE
        // 删不掉仍被列引用的 enum，导致下一个文件撞 pg_type_typname_nsp_index /
        // pg_class_relname_nsp_index。代价是内存随文件累积，靠下面抬高堆上限兜底。
        singleFork: true,
        execArgv: ['--max-old-space-size=8192']
      }
    }
  }
});
