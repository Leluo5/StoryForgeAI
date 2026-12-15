// M5 T06：反代安全头核验（预发/生产用）。
// 用法：M5_BASE_URL=https://storyforge.example.com node scripts/m5/check-headers.mjs
// 退出码 0 = 全部存在且取值符合基线；1 = 有缺失/不符（用于发布门禁 G3）。
const baseUrl = process.env.M5_BASE_URL;
if (!baseUrl) {
  console.error('缺少 M5_BASE_URL（例如 https://storyforge.example.com）');
  process.exit(1);
}

const expected = {
  'strict-transport-security': /max-age=31536000/,
  'x-content-type-options': /^nosniff$/,
  'referrer-policy': /^strict-origin-when-cross-origin$/,
  'x-frame-options': /^DENY$/,
  'content-security-policy': /default-src 'self'.*script-src 'self'.*frame-ancestors 'none'/
};

async function check(path) {
  const response = await fetch(new URL(path, baseUrl), { redirect: 'manual' });
  const failures = [];
  for (const [header, pattern] of Object.entries(expected)) {
    const value = response.headers.get(header);
    if (!value || !pattern.test(value)) failures.push(`${header}=${value ?? '(缺失)'}`);
  }
  return { path, status: response.status, failures };
}

const targets = ['/', '/api/v1/health'];
let failed = false;
for (const path of targets) {
  const result = await check(path);
  if (result.failures.length > 0) {
    failed = true;
    console.error(`[headers] ${path} HTTP ${result.status} 未通过：${result.failures.join('；')}`);
  } else {
    console.log(`[headers] ${path} HTTP ${result.status} 通过（HSTS/CSP/Referrer/X-Frame/NoSniff 齐全）`);
  }
}
process.exitCode = failed ? 1 : 0;
