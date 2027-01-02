// ───────────────────────────── ArkClaw A2A 端点 URL 校验 ─────────────────────────────
// 边界（安全约束）：仅允许 http / https；发请求前校验 host，拒绝 localhost、环回、
// 私有和保留地址；URL 不允许携带用户名 / 密码（凭据只走鉴权请求头 / env）。
// 纯函数：同输入同输出，不发起任何网络请求。

/** 单条 CIDR：基址（数值）+ 前缀长度 */
interface CidrRange {
  base: number;
  bits: number;
}

/** IPv4 私有 / 环回 / 保留 / 链路本地 / CGNAT / 文档段（按 RFC 6890 口径取常用集合） */
const FORBIDDEN_IPV4_RANGES: CidrRange[] = [
  { base: 0x00000000, bits: 8 }, // 0.0.0.0/8 「本网络」
  { base: 0x0a000000, bits: 8 }, // 10/8 私有
  { base: 0x64400000, bits: 10 }, // 100.64/10 CGNAT
  { base: 0x7f000000, bits: 8 }, // 127/8 环回
  { base: 0xa9fe0000, bits: 16 }, // 169.254/16 链路本地
  { base: 0xac100000, bits: 12 }, // 172.16/12 私有
  { base: 0xc0000000, bits: 24 }, // 192.0.0/24 保留
  { base: 0xc0000200, bits: 24 }, // 192.0.2/24 TEST-NET-1
  { base: 0xc0a80000, bits: 16 }, // 192.168/16 私有
  { base: 0xc6120000, bits: 15 }, // 198.18/15 基准测试
  { base: 0xc6336400, bits: 24 }, // 198.51.100/24 TEST-NET-2
  { base: 0xcb007100, bits: 24 }, // 203.0.113/24 TEST-NET-3
  { base: 0xe0000000, bits: 4 }, // 224/4 组播
  { base: 0xf0000000, bits: 4 } // 240/4 保留（含广播）
];

function ipv4ToInt(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function inCidr(value: number, range: CidrRange): boolean {
  const shift = 32 - range.bits;
  return (value >>> shift) === (range.base >>> shift);
}

function forbiddenIpv4(host: string): boolean {
  const value = ipv4ToInt(host);
  if (value === null) return false;
  return FORBIDDEN_IPV4_RANGES.some((range) => inCidr(value, range));
}

function forbiddenIpv6(host: string): boolean {
  // IPv6 字面量（URL hostname 已去方括号、小写）
  // ::ffff: 映射段（Node 规范化为十六进制形态如 ::ffff:c0a8:101，也可能保留点分形态）→ 展开内嵌 IPv4 判定
  if (host.startsWith('::ffff:')) {
    const tail = host.slice(7);
    if (tail.includes('.')) return forbiddenIpv4(tail);
    const hextets = tail.split(':').filter((part) => part !== '');
    if (hextets.length === 2) {
      const bytes = hextets
        .map((hextet) => parseInt(hextet, 16))
        .filter((value) => Number.isFinite(value))
        .flatMap((value) => [(value >> 8) & 255, value & 255]);
      if (bytes.length === 4) return forbiddenIpv4(bytes.join('.'));
    }
    return true; // 无法解析的映射段保守拒绝
  }
  if (host === '::' || host === '::1') return true; // 未指定 / 环回
  if (host.startsWith('fc') || host.startsWith('fd')) return true; // fc00::/7 唯一本地
  const first = host.slice(0, 4);
  if (first === 'fe80' || first === 'fe90' || first === 'fea0' || first === 'feb0') return true; // fe80::/10 链路本地
  if (first === 'ff00') return true; // ff00::/8 组播
  return false;
}

function forbiddenHostname(host: string): boolean {
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local')) return true; // mDNS 保留命名
  if (forbiddenIpv4(host) || forbiddenIpv6(host)) return true;
  return false;
}

/**
 * 校验 A2A 端点为「公网可达」的 http / https URL。
 * 不合法（协议 / 主机 / 凭据）时抛出带原因的 Error，由调用方决定 fail-fast 或拒绝调用。
 */
export function parsePublicHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('ArkClaw 端点不是合法 URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('ArkClaw 端点仅允许 http / https 协议');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('ArkClaw 端点不允许携带用户名 / 密码（凭据只走鉴权请求头）');
  }
  const host = url.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  if (forbiddenHostname(host)) {
    throw new Error('ArkClaw 端点禁止 localhost / 环回 / 私有 / 保留地址');
  }
  return url;
}
