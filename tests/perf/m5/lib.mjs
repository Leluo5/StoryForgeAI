// M5 性能采样公共基建：服务启动、登录、HTTP 调用、硬件信息与结果落盘。
// 独立于 @playwright/test 运行（编辑器/千章脚本由 Playwright 驱动，这里只做 HTTP 与编排）。
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem, platform, arch } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
export const OUT_DIR = resolve(ROOT, 'test-results/perf/m5');
export const API_PORT = Number(process.env.M5_API_PORT ?? 3002);
export const WEB_PORT = Number(process.env.M5_WEB_PORT ?? 5173);
export const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
export const API_BASE = `${API_ORIGIN}/api/v1`;
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
export const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://storyforge:storyforge@127.0.0.1:5433/storyforge_test';
export const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6380';
export const AUTHOR = {
  email: process.env.AUTHOR_EMAIL ?? 'author@example.com',
  displayName: process.env.AUTHOR_DISPLAY_NAME ?? 'Author',
  password: process.env.AUTHOR_PASSWORD ?? 'storyforge123'
};

export function log(message) {
  process.stdout.write(`[m5] ${message}\n`);
}

export function apiEnv(extra = {}) {
  return {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL,
    REDIS_URL,
    PORT: String(API_PORT),
    WEB_ORIGIN,
    AUTHOR_EMAIL: AUTHOR.email,
    AUTHOR_DISPLAY_NAME: AUTHOR.displayName,
    AUTHOR_PASSWORD: AUTHOR.password,
    npm_config_engine_strict: 'false',
    ...extra
  };
}

/** 准备测试库（重置 + 种作者）；性能脚本默认执行一次，M5_SKIP_PREPARE=1 可跳过 */
export async function prepareDatabase() {
  if (process.env.M5_SKIP_PREPARE === '1') {
    log('跳过数据库准备（M5_SKIP_PREPARE=1）');
    return;
  }
  log('准备测试数据库…');
  await new Promise((resolveRun, rejectRun) => {
    const child = spawn('pnpm', ['--config.engine-strict=false', '--filter', '@storyforge/api', 'test:prepare'], {
      cwd: ROOT,
      env: apiEnv(),
      stdio: 'inherit',
      shell: process.platform === 'win32'
    });
    child.on('exit', (code) => (code === 0 ? resolveRun() : rejectRun(new Error(`test:prepare 退出码 ${code}`))));
    child.on('error', rejectRun);
  });
}

export function spawnService(command, args, env) {
  const child = spawn(command, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: 'ignore',
    shell: process.platform === 'win32',
    // 独立进程组：pnpm 会再派生 tsx/vite 子进程，kill 负 pid 才能整组退出，
    // 否则残留实例会和后续「并发=1」的队列采样抢同一队列。
    detached: true
  });
  child.on('error', (error) => log(`子进程启动失败：${error.message}`));
  return child;
}

export async function waitFor(url, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      // 服务未就绪
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  throw new Error(`服务未在 ${timeoutMs}ms 内就绪：${url}`);
}

export async function isUp(url) {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}

/** 等待服务端口释放（避免残留实例与后续采样互相干扰） */
export async function waitForDown(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isUp(url))) return true;
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  return false;
}

/** 启动 API（未运行时）并等待健康检查 */
export async function ensureApi(extraEnv = {}) {
  const health = `${API_BASE}/health`;
  if (await isUp(health)) {
    log(`复用已在运行的 API（${API_ORIGIN}）`);
    return null;
  }
  log('启动 API…');
  const child = spawnService('pnpm', ['--filter', '@storyforge/api', 'start'], apiEnv(extraEnv));
  await waitFor(health);
  return child;
}

/** 启动 web（vite dev，未运行时） */
export async function ensureWeb() {
  if (await isUp(WEB_ORIGIN)) {
    log(`复用已在运行的 web（${WEB_ORIGIN}）`);
    return null;
  }
  log('启动 web…');
  const child = spawnService('pnpm', ['--filter', '@storyforge/web', 'dev'], {
    E2E_WEB_PORT: String(WEB_PORT),
    npm_config_engine_strict: 'false'
  });
  await waitFor(WEB_ORIGIN);
  return child;
}

export function stopChildren(children) {
  for (const child of children.filter(Boolean)) {
    try {
      // 负 pid 终止整个进程组（pnpm -> tsx / vite）；失败再退回单进程 kill
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        // 已退出
      }
    }
  }
}

/** 登录并返回 cookie/CSRF（写操作需 x-csrf-token 双提交） */
export async function login(base = API_BASE) {
  const response = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: AUTHOR.email, password: AUTHOR.password })
  });
  if (!response.ok) throw new Error(`登录失败：HTTP ${response.status} ${await response.text()}`);
  const jar = new Map();
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';')[0];
    const index = pair.indexOf('=');
    jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  const session = jar.get('storyforge_session');
  const csrf = jar.get('storyforge_csrf');
  if (!session || !csrf) throw new Error('登录响应未包含 session/csrf Cookie');
  return {
    csrf,
    cookie: `storyforge_session=${session}; storyforge_csrf=${csrf}`,
    base,
    async request(path, options = {}) {
      const method = options.method ?? 'GET';
      const headers = { cookie: this.cookie, ...(options.headers ?? {}) };
      if (options.body !== undefined) headers['content-type'] = 'application/json';
      if (!['GET', 'HEAD'].includes(method)) headers['x-csrf-token'] = this.csrf;
      return fetch(`${this.base ?? base}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body)
      });
    }
  };
}

export async function jsonOf(response) {
  const payload = await response.json();
  if (!response.ok) throw new Error(`HTTP ${response.status}：${JSON.stringify(payload)}`);
  return payload.data;
}

export function hardware() {
  const info = cpus();
  return {
    platform: `${platform()} ${arch()}`,
    cpu: info[0]?.model ?? 'unknown',
    cores: info.length,
    memoryGb: Number((totalmem() / 1024 ** 3).toFixed(1)),
    node: process.version
  };
}

export function saveResult(name, data) {
  if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });
  const file = resolve(OUT_DIR, `${name}.json`);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  log(`结果写入 ${file}`);
  return file;
}

export function readResult(name) {
  const file = resolve(OUT_DIR, `${name}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** 幂等获取/创建作品 */
export async function ensureWork(client, title, description = 'M5 发布加固性能数据集') {
  const list = await jsonOf(await client.request('/works'));
  const found = (list.works ?? []).find((work) => work.title === title);
  if (found) return found;
  const created = await jsonOf(
    await client.request('/works', { method: 'POST', body: { title, description } })
  );
  return created.work;
}

/** 确保作品下至少有一个卷与章节，返回 { volume, chapter } */
export async function ensureChapter(client, workId) {
  const tree = await jsonOf(await client.request(`/works/${workId}/tree`));
  let volume = tree.volumes[0];
  if (!volume) {
    volume = await jsonOf(await client.request(`/works/${workId}/volumes`, {
      method: 'POST',
      body: { title: '性能卷' }
    }));
  }
  let chapter = tree.chapters[0];
  if (!chapter) {
    const created = await jsonOf(await client.request(`/works/${workId}/volumes/${volume.id}/chapters`, {
      method: 'POST',
      body: { title: '性能章节' }
    }));
    chapter = created.chapter ?? created;
  }
  return { volume, chapter, tree };
}

/** 并发受限的批量执行 */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}
