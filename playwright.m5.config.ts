import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

// M5 T09：浏览器矩阵配置。
// 本仓库可自动化的 A 级载体：Chromium（Chrome 等价）与 Firefox；
// Edge 需要 Windows channel、Safari/WebKit 需要 macOS 或完整 Linux 依赖（本沙箱缺 libavif/libmanette），
// 由 CI/预发补齐后以同一配置追加 project 即可。
export default defineConfig({
  ...base,
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } }
  ]
});
