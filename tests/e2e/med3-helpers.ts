// M-Ed-3 T09：装饰层 E2E 种子基建。
// 通过 API 创建作品/章节并写入多段文档；通过 pg 直连插入角色/扫描/段落级归档锚点，
// 锚点 excerpt_hash 与正文块文本精确匹配（service 惰性失效判定要求一致，否则被标 invalid 不返回）。
import { expect, type Page } from '@playwright/test';
import { createEmptyDocument, replaceDocumentOperations } from '@storyforge/editor-schema';
import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { e2eEnvironment } from './e2e-env';
import { login, type ChapterLocation } from './m1-helpers';

// 锚点挂到少数角色下，减少角色行数；每角色一个扫描作业（scan_id 外键需存在）。
const CHARACTER_COUNT = 2;

export interface SeedDecorationChapterOptions {
  /** 正文章节段数（每段一个 pid，承载 2 万字左右正文） */
  paragraphCount: number;
  /** 角色归档锚点数（<= paragraphCount，每个 pid 至多一个锚点） */
  anchorCount: number;
  /** 每个锚点角色名标签（E2E 断言 role widget aria-label 用） */
  markLabel?: string;
}

export interface SeededDecorationChapter {
  location: ChapterLocation;
  /** 每个锚点对应的 paragraph pid（按文档顺序） */
  pids: string[];
}

// 生成 n 段文档，每段一个 UUID pid，文本唯一。返回文档、pids 与按序文本（锚点 hash 用）。
export function buildParagraphDocument(paragraphCount: number): { document: unknown; pids: string[]; texts: string[] } {
  const pids: string[] = [];
  const texts: string[] = [];
  const content = Array.from({ length: paragraphCount }, (_, i) => {
    const pid = randomUUID();
    const text = `第${i + 1}段正文用于装饰层基准测试，确保文本唯一且长度适中。`;
    pids.push(pid);
    texts.push(text);
    return { type: 'paragraph', attrs: { pid }, content: [{ type: 'text', text }] };
  });
  return { document: { type: 'doc', content }, pids, texts };
}

// 计算 service 侧一致的 excerpt_hash：sha256(block.text).hex.slice(0,64)，block.text 为段落合并文本 trim。
function anchorHash(paragraphText: string): string {
  return createHash('sha256').update(paragraphText).digest('hex').slice(0, 64);
}

// 写入多段文档到章节（全量替换：base_version 0 → sequence 1）。
async function writeParagraphDocument(page: Page, location: ChapterLocation, document: unknown): Promise<void> {
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'storyforge_csrf')?.value;
  expect(csrf).toBeTruthy();
  const response = await page.request.post(
    `/api/v1/works/${encodeURIComponent(location.workId)}/chapters/${encodeURIComponent(location.chapterId)}/changes`,
    {
      headers: { 'x-csrf-token': csrf! },
      data: {
        change_id: randomUUID(),
        client_id: randomUUID(),
        sequence: 1,
        base_version: 0,
        operations: replaceDocumentOperations(createEmptyDocument(), document as never)
      }
    }
  );
  expect(response.ok()).toBe(true);
}

// 直连 seed：插入角色、扫描作业与段落锚点。excerpt_hash 与对应段落文本 sha256 一致，
// 否则 service 惰性失效判定会标 invalid 且不返回（paragraph_marks 只出 active 且 pid 匹配）。
async function seedAnchors(
  databaseUrl: string,
  workId: string,
  chapterId: string,
  pids: string[],
  texts: string[],
  anchorCount: number,
  markLabel: string
): Promise<string[]> {
  const pool = new Pool({ connectionString: databaseUrl });
  const characterIds: string[] = [];
  try {
    for (let c = 0; c < CHARACTER_COUNT; c += 1) {
      const characterId = randomUUID();
      characterIds.push(characterId);
      await pool.query(
        `INSERT INTO characters (id, work_id, name, name_key, personality, experience, attributes, status, origin, version, archived_at)
         VALUES ($1, $2, $3, $4, '', '', '[]'::jsonb, 'archived', 'manual', 1, now())`,
        [characterId, workId, `归档角色${c + 1}`, `归档角色${c + 1}`.toLowerCase()]
      );
      const scanId = randomUUID();
      await pool.query(
        `INSERT INTO character_archive_scans (id, work_id, character_id, requested_by, status, total_chapters, scanned_chapters, matched_paragraphs)
         VALUES ($1, $2, $3, $4, 'succeeded', 1, 1, $5)`,
        [scanId, workId, characterId, randomUUID(), 0]
      );
      const perCharacter = Math.ceil(anchorCount / CHARACTER_COUNT);
      const start = c * perCharacter;
      const end = Math.min(start + perCharacter, anchorCount);
      for (let i = start; i < end; i += 1) {
        const pid = pids[i];
        const text = texts[i];
        if (!pid || !text) continue;
        await pool.query(
          `INSERT INTO character_text_anchors
             (id, work_id, character_id, chapter_id, scan_id, paragraph_pid, matched_name, excerpt, excerpt_hash, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active')`,
          [randomUUID(), workId, characterId, chapterId, scanId, pid, markLabel, markLabel, anchorHash(text)]
        );
      }
    }
  } finally {
    await pool.end();
  }
  return characterIds;
}

// 经 API 建作品与首章，刻意不经过编辑器：若先让工作台打开章节（建立本地 WAL 快照，server_version=0），
// 随后再经 /changes 外部写入把服务端推进到 v1，重新打开时快照基线 0 ≠ 服务端 1，
// use-chapter-writer 会直接进入「版本冲突」并展示本地空文档（段落 pid 全丢，装饰自然为空）。
async function createWorkViaApi(page: Page, title: string): Promise<ChapterLocation> {
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'storyforge_csrf')?.value;
  expect(csrf).toBeTruthy();
  const response = await page.request.post('/api/v1/works', {
    headers: { 'x-csrf-token': csrf! },
    data: { title, description: 'M-Ed-3 装饰层视口化 E2E 种子作品' }
  });
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { data: { work: { id: string }; first_chapter_id: string } };
  return { workId: body.data.work.id, chapterId: body.data.first_chapter_id };
}

// 完整种子：登录 → 建作品/章节 → 写多段文档 → 插入锚点。返回位置与 pid 列表。
export async function seedDecorationsChapter(
  page: Page,
  title: string,
  options: SeedDecorationChapterOptions
): Promise<SeededDecorationChapter> {
  const { paragraphCount, anchorCount, markLabel = '已归档' } = options;
  const { databaseUrl } = e2eEnvironment();

  await login(page);
  const location = await createWorkViaApi(page, title);

  const { document, pids, texts } = buildParagraphDocument(paragraphCount);
  await writeParagraphDocument(page, location, document);
  await seedAnchors(databaseUrl, location.workId, location.chapterId, pids, texts, anchorCount, markLabel);
  return { location, pids };
}
