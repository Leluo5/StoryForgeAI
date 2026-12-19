import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// G2 地图渲染耗时基准（M3c-6 L1 读者信息差）：独立于 `pnpm run ci` 的 workspace，
// 避免性能阈值进入常规门禁；按 `pnpm perf:plot-facts` 显式执行。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export default defineConfig({
  root,
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./apps/web/src/test/setup.ts'],
    include: ['tests/perf/plot-facts-map/map-render.bench.tsx'],
    testTimeout: 180_000,
    // 基准必须独占进程：并行 worker 会污染耗时读数
    fileParallelism: false,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } }
  }
});
