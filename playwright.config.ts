import { defineConfig } from '@playwright/test';
import { e2eEnvironment } from './tests/e2e/e2e-env';

const e2e = e2eEnvironment();
// 浏览器验收端口：默认 5173；若本机该端口落在 Windows 动态端口排除段（无法 bind），
// 可在 .env 用 E2E_WEB_PORT 覆盖（CI 不设置，保持默认）。
const webPort = Number(process.env.E2E_WEB_PORT ?? 5173);
const webOrigin = `http://127.0.0.1:${webPort}`;

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  outputDir: 'test-results/playwright',
  globalSetup: './tests/e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }]
  ],
  use: {
    baseURL: webOrigin,
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure'
  },
  webServer: [
    {
      command: 'pnpm --filter @storyforge/api start',
      // 必须与 apps/web/vite.config.ts 的 /api 代理目标一致（FastGPT 占用 3001，API 用 3002），
      // 否则浏览器请求会被代理到未监听的端口，E2E 全部连接失败。
      url: 'http://127.0.0.1:3002/api/v1/health',
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: e2e.databaseUrl,
        REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6380',
        PORT: '3002',
        WEB_ORIGIN: webOrigin,
        SESSION_TTL_SECONDS: '604800',
        // M-Ed-6 T09：批注层灰度在浏览器 E2E 中固定关闭，用于验证「后端 503 + 前端零请求」
        ANNOTATION_LAYER: 'false',
        ANNOTATION_LAYER_AUTHOR_WHITELIST: '',
        ANNOTATION_LAYER_WORK_WHITELIST: '',
        // W28：设置页 e2e 需要面板开启；生产默认关闭，仅在验收环境打开
        FEATURE_SETTINGS_PANEL: 'true'
      }
    },
    {
      command: 'pnpm --filter @storyforge/web dev',
      url: webOrigin,
      reuseExistingServer: false,
      timeout: 120_000,
      // 端口经环境变量传给 vite.config（--port 参数在 PowerShell 下经 pnpm 转发不可靠）
      env: { E2E_WEB_PORT: String(webPort) }
    }
  ]
});
