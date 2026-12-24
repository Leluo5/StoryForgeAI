import { expect, type Page } from '@playwright/test';
import { loginAndOpenChapter, type ChapterLocation } from './m1-helpers';

export type M2Location = ChapterLocation;

export { loginAndOpenChapter };

export type PendingGroupName = '修订' | '版本' | '评论' | '待办' | '审计';

/**
 * 切换到右侧「待处理」身份下的指定分组。
 * W20 起修订 / 版本 / 评论 / 待办不再是独立右栏页签，统一收口到「待处理」面板的折叠分组。
 */
export async function openPanel(page: Page, name: PendingGroupName): Promise<void> {
  await page.getByRole('tab', { name: '待处理', exact: true }).click();
  const group = page.locator('aside.workbench-right details.pending-panel__group')
    .filter({ has: page.locator('summary', { hasText: name }) })
    .first();
  const expanded = await group.evaluate((element) => (element as HTMLDetailsElement).open);
  if (!expanded) {
    await group.locator('summary').click();
  }
  await expect(group).toHaveAttribute('open', '');
}

/** 等待面板内某文本可见（仅匹配当前可见面板，过滤掉 hidden 子树中同名文本，如创作工具里的 AI 面板标题）。 */
export async function expectPanelText(page: Page, text: string | RegExp): Promise<void> {
  await expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });
}
