import { spawnSync } from 'node:child_process';

export default function globalSetup(): void {
  const result = spawnSync('pnpm', ['--filter', '@storyforge/api', 'test:prepare'], {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
    // Node 22 禁止直接 spawn Windows 的 .cmd 文件；本机 pnpm 是 pnpm.exe，交给 shell 解析。
    shell: process.platform === 'win32'
  });
  // pnpm 包装层可能把真实错误（如 tsx 未找到、ENV 缺失）藏在 exit code 里，
  // 这里回落到子进程自身输出，避免只看到一行「preparation failed」而无法定位。
  const detail = result.error?.message
    ?? String(result.stdout ?? '').slice(-800)
    ?? String(result.stderr ?? '').slice(-800)
    ?? `exit code ${result.status}`;
  if (result.status !== 0) throw new Error(`E2E database preparation failed: ${detail.trim()}`);
}
