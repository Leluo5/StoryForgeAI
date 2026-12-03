// M-Ed-3 T10 辅助：查询基准章节 URL（med3-decorations.spec.ts 用例① seed 的章节）。
// 运行：node scripts/bench-query-chapter.mjs
// 输出：基准章节 URL（供 BENCH_CHAPTER_URL 使用）。
import pg from 'pg';

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://storyforge:storyforge@127.0.0.1:5433/storyforge_test';
const client = new pg.Client({ connectionString: DATABASE_URL });

try {
  await client.connect();
  const { rows } = await client.query(
    `SELECT w.id AS work_id, c.id AS chapter_id, c.title
     FROM chapters c
     JOIN works w ON w.id = c.work_id
     WHERE c.title LIKE '%装饰%'
     ORDER BY c.position ASC
     LIMIT 5`
  );
  if (rows.length === 0) {
    console.log('未找到基准章节（先运行 med3-decorations.spec.ts 生成）。');
  } else {
    for (const row of rows) {
      const url = `/works/${encodeURIComponent(row.work_id)}/write/${encodeURIComponent(row.chapter_id)}?tab=manuscript&panel=chapter`;
      console.log(`${row.title} -> ${url}`);
    }
  }
} catch (error) {
  console.error(`查询失败: ${error.message}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
