import { Client } from 'pg';
import { runAdminDatabaseDdl, TEST_DATABASE_ADVISORY_LOCK_KEY, testDatabaseShard } from './test-database';

// 分片库若不存在则创建（幂等）。方案 A 下每个 CI matrix job 是独立进程，各连自己的
// storyforge_test_shard_<index>_test 库；CI 只预建主库 storyforge_test，分片库必须在此
// 懒创建，否则 api-e2e 会连到不存在的库。CREATE DATABASE 不能跑在事务内，需独立连接。
async function ensureShardDatabaseExists(): Promise<void> {
  const shard = testDatabaseShard();
  const database = new URL(shard.url).pathname.replace(/^\//, '');
  const url = new URL(shard.url);
  url.pathname = '/postgres'; // 连管理员库
  const admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
    if (exists.rowCount === 0) {
      // CREATE DATABASE 需要 pg_database 上的全局排他锁；runAdminDatabaseDdl 内部已在
      // /postgres 会话上取隔离库 DDL advisory lock，避免与其他分片 job 的隔离库 DDL
      // 互相阻塞到 hook 超时。
      await runAdminDatabaseDdl([`CREATE DATABASE ${JSON.stringify(database)}`]);
    }
  } finally {
    await admin.end();
  }
}

// 只在当前分片自己的库上取 advisory lock。方案 A 下每个 CI matrix job 是独立进程，
// 各连自己的 storyforge_test_shard_<index>_test 库，互不阻塞；该锁只防「同分片并发」。
// 不再循环锁所有库（旧实现为单库串行模式准备的）。
export default async function setup(): Promise<() => Promise<void>> {
  await ensureShardDatabaseExists();
  const shard = testDatabaseShard();
  const client = new Client({ connectionString: shard.url });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1, $2)', [...TEST_DATABASE_ADVISORY_LOCK_KEY]);
  } catch (error) {
    await client.end();
    throw error;
  }

  return async () => {
    try {
      await client.query('SELECT pg_advisory_unlock($1, $2)', [...TEST_DATABASE_ADVISORY_LOCK_KEY]);
    } finally {
      await client.end();
    }
  };
}
