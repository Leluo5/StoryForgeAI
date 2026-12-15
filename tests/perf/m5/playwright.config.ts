import { defineConfig } from '@playwright/test';

// M5 性能采样专用配置：不启动 webServer、不重置数据库（数据集由 tests/perf/m5/run.mjs 预置），
// 服务地址由 M5_WEB_ORIGIN 传入，默认与 E2E 一致（127.0.0.1:5173）。
const baseURL = process.env.M5_WEB_ORIGIN ?? 'http://127.0.0.1:5173';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  outputDir: '../../../test-results/perf/m5/playwright',
  fullyParallel: false,
  workers: 1,
  timeout: 300_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL,
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  }
});
