// M-Ed-4 T10：联动与快捷键 E2E 基建。
// 通过 API 建作品/章节并写入小段正文，供联动（D10）与快捷键（D11/D12）验收复用。
import { expect, type Page } from '@playwright/test';
import { createEmptyDocument, replaceDocumentOperations } from '@storyforge/editor-schema';
import { randomUUID } from 'node:crypto';
import { login, type ChapterLocation } from './m1-helpers';

export interface SeededWritingChapter {
  location: ChapterLocation;
  /** 正文段落文本（选区断言用） */
  paragraphs: string[];
}

/** 登录并新建作品/章节，写入三段正文（顺序写入 changes，sequence 递增）。 */
export async function seedWritingChapter(page: Page, title: string, paragraphs: string[]): Promise<SeededWritingChapter> {
  await login(page);
  await page.getByRole('button', { name: '新建作品', exact: true }).click();
  await page.getByLabel('作品名称').fill(title);
  await page.getByLabel('作品简介').fill('M-Ed-4 联动与快捷键 E2E 种子作品');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await page.waitForURL(/\/works\/[^/]+\/write\/[^/]+/);
  const location: ChapterLocation = {
    workId: new URL(page.url()).pathname.split('/')[2]!,
    chapterId: new URL(page.url()).pathname.split('/')[4]!
  };

  const content = paragraphs.map((text) => ({
    type: 'paragraph',
    attrs: { pid: randomUUID() },
    content: [{ type: 'text', text }]
  }));
  const document = { type: 'doc', content };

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
  return { location, paragraphs };
}
