import { Client } from 'pg';
import { TEST_DATABASE_ADVISORY_LOCK_KEY, testDatabaseShard } from './test-database';

// 只在当前分片自己的库上取 advisory lock。方案 A 下每个 CI matrix job 是独立进程，
// 各连自己的 storyforge_test_shard_<index>_test 库，互不阻塞；该锁只防「同分片并发」。
// 不再循环锁所有库（旧实现为单库串行模式准备的）。
export default async function setup(): Promise<() => Promise<void>> {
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
