// 模型配置中心 P1b · cURL 解析器（纯函数，不执行 shell、不访问网络）。
// 第一期只接受 HTTP/HTTPS POST、JSON 请求体含字符串 model 与数组 messages、
// URL 路径以 /chat/completions 结尾的 OpenAI 兼容 Chat Completions 形态。
// 支持引号、转义、多行续行与常见参数；无法保证语义的选项直接拒绝，不做静默忽略。
import { isIP } from 'node:net';
import type { CurlAuthKind, CurlTemplate, ModelConnectionSummary } from '@storyforge/contracts';
import { CURL_HEADER_MAX_COUNT } from '@storyforge/contracts';

// ───────────────────────────── 错误类 ─────────────────────────────

/** 通用解析失败（语法无法解析 / 缺 URL / 选项无法保证语义） */
export class CurlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CurlParseError';
  }
}

/** 协议不支持（非 POST / 路径非 chat/completions / 缺 model 或 messages） */
export class CurlProtocolError extends CurlParseError {
  constructor(message: string) {
    super(message);
    this.name = 'CurlProtocolError';
  }
}

/** 端点被禁止（非 HTTP/HTTPS / 回环 / 私网 / 链路本地 / 云元数据） */
export class CurlEndpointBlockedError extends CurlParseError {
  constructor(message: string) {
    super(message);
    this.name = 'CurlEndpointBlockedError';
  }
}

// ───────────────────────────── 常量 ─────────────────────────────

const CHAT_COMPLETIONS_PATH = '/chat/completions';

// ───────────────────────────── 地址安全判断 ─────────────────────────────

/**
 * 判断 URL 端点是否被禁止访问（SSRF 边界）。
 * 只允许 http/https；禁止回环、私网、链路本地、云元数据地址与 localhost。
 * 本机/内网端点须由部署配置显式放行（首期统一拒绝，不默认放行）。
 */
export function isBlockedEndpoint(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;

  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === 'localhost.localdomain' || host.endsWith('.localhost')) return true;
  if (host === 'metadata.google.internal' || host === 'metadata') return true;

  // IPv6 字面量带方括号（[::1]）：去掉方括号再判断
  const bareHost = host.replace(/^\[|\]$/g, '');
  // IPv4 / IPv6 字面量：直接用 net.isIP 判断
  if (isIP(bareHost) !== 0) {
    if (isIP(bareHost) === 6) {
      // IPv6 回环/链路本地：::1、fe80::/10、fc00::/7（ULA）
      const lower = bareHost.toLowerCase();
      if (lower === '::1' || lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
      return false;
    }
    // IPv4
    const octets = bareHost.split('.').map((o) => Number(o));
    if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return true;
    const [a, b] = octets as [number, number, number, number];
    if (a === 127) return true; // 回环
    if (a === 10) return true; // 私网
    if (a === 172 && b >= 16 && b <= 31) return true; // 私网
    if (a === 192 && b === 168) return true; // 私网
    if (a === 169 && b === 254) return true; // 链路本地（含云元数据 169.254.169.254）
    if (a === 0 || a === 100 || (a >= 224 && a <= 239)) return true; // 保留/共享/CGNAT/组播
    return false;
  }

  // 非字面量主机名（域名）：首期保守拒绝回环类别名，其余按域名允许（DNS 解析在运行时再做一次校验）
  return false;
}

// ───────────────────────────── 解析 ─────────────────────────────

interface ParsedArg {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

/**
 * 把 cURL 命令行拆成参数数组，处理引号、转义与反斜杠续行。
 * 只做词法切分，不执行 shell；双引号内 \x 转义、单引号原样、\ 续行连接下一行。
 */
function tokenize(curlText: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaping = false;

  const push = () => {
    if (current.length > 0) {
      tokens.push(current);
      current = '';
    }
  };

  for (let i = 0; i < curlText.length; i++) {
    const ch = curlText[i]!;
    if (escaping) {
      // 反斜杠转义：双引号内 \x → x；单引号内原样保留；续行（行尾 \ + 换行）跳过
      if (ch === '\n' || ch === '\r') {
        escaping = false;
        continue;
      }
      current += inSingle ? '\\' + ch : ch;
      escaping = false;
      continue;
    }
    if (ch === '\\') {
      escaping = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r')) {
      push();
      continue;
    }
    current += ch;
  }
  if (escaping) current += '\\';
  if (inSingle || inDouble) {
    throw new CurlParseError('cURL 引号未闭合');
  }
  push();
  return tokens;
}

/** 常见参数取值器：返回该参数的下一项值，并消费；无值返回 null */
function takeValue(args: string[], index: number): { value: string | null; next: number } {
  if (index + 1 >= args.length) return { value: null, next: index + 1 };
  return { value: args[index + 1]!, next: index + 2 };
}

/**
 * 解析 cURL 文本为规范化模板。
 * @throws CurlParseError / CurlProtocolError / CurlEndpointBlockedError
 */
export function parseCurlText(curlText: string): CurlTemplate {
  const trimmed = curlText.trim();
  if (!trimmed) throw new CurlParseError('cURL 文本为空');
  if (!/^curl\b/i.test(trimmed)) throw new CurlParseError('不是 curl 命令');

  const args = tokenize(trimmed);
  if (args.length < 2) throw new CurlParseError('cURL 缺少 URL');

  const parsed: ParsedArg = { url: '', method: 'POST', headers: {}, body: null };
  let i = 1; // 跳过 curl
  let sawBody = false;

  while (i < args.length) {
    const arg = args[i]!;
    switch (arg) {
      case '-X':
      case '--request': {
        const { value, next } = takeValue(args, i);
        if (value === null) throw new CurlParseError(`${arg} 缺少请求方法`);
        parsed.method = value.toUpperCase();
        i = next;
        break;
      }
      case '-H':
      case '--header': {
        const { value, next } = takeValue(args, i);
        if (value === null) throw new CurlParseError(`${arg} 缺少请求头`);
        const colon = value.indexOf(':');
        if (colon <= 0) throw new CurlParseError(`请求头格式非法：${value}`);
        const name = value.slice(0, colon).trim().toLowerCase();
        const headerValue = value.slice(colon + 1).trim();
        parsed.headers[name] = headerValue;
        i = next;
        break;
      }
      case '-d':
      case '--data':
      case '--data-raw':
      case '--data-binary': {
        if (sawBody) throw new CurlParseError('仅支持一个请求体参数');
        const { value, next } = takeValue(args, i);
        if (value === null) throw new CurlParseError(`${arg} 缺少请求体`);
        parsed.body = value;
        sawBody = true;
        i = next;
        break;
      }
      case '--url': {
        const { value, next } = takeValue(args, i);
        if (value === null) throw new CurlParseError('--url 缺少地址');
        parsed.url = value;
        i = next;
        break;
      }
      default: {
        if (arg.startsWith('-') && arg !== '-') {
          // 无法保证语义的选项（如 -k/--insecure、-L/--location、-u/--user、--compressed 等）：显式拒绝
          throw new CurlParseError(`不支持的 cURL 选项：${arg}`);
        }
        if (!parsed.url) {
          parsed.url = arg;
          i++;
          break;
        }
        throw new CurlParseError(`无法解析的参数：${arg}`);
      }
    }
  }

  if (!parsed.url) throw new CurlParseError('缺少 URL');
  if (isBlockedEndpoint(parsed.url)) throw new CurlEndpointBlockedError('端点地址被禁止访问');
  if (parsed.method !== 'POST') throw new CurlProtocolError('仅支持 POST 请求');

  // 协议形态校验：URL 路径必须以 /chat/completions 结尾
  const parsedUrl = new URL(parsed.url);
  if (!parsedUrl.pathname.endsWith(CHAT_COMPLETIONS_PATH)) {
    throw new CurlProtocolError('仅支持以 /chat/completions 结尾的路径');
  }

  // 请求体必须是合法 JSON 对象，含字符串 model 与数组 messages
  if (parsed.body === null) throw new CurlProtocolError('缺少 JSON 请求体');
  let bodyObj: Record<string, unknown>;
  try {
    bodyObj = JSON.parse(parsed.body) as Record<string, unknown>;
  } catch {
    throw new CurlProtocolError('请求体不是合法 JSON');
  }
  if (typeof bodyObj.model !== 'string' || bodyObj.model.length === 0) {
    throw new CurlProtocolError('请求体缺少字符串 model');
  }
  if (!Array.isArray(bodyObj.messages)) {
    throw new CurlProtocolError('请求体缺少 messages 数组');
  }

  if (Object.keys(parsed.headers).length > CURL_HEADER_MAX_COUNT) {
    throw new CurlParseError(`请求头数量超过上限 ${CURL_HEADER_MAX_COUNT}`);
  }

  // 鉴权方式派生
  const auth = inferAuthKind(parsed.headers);

  return {
    type: 'curl_openai_chat',
    protocol_version: 1,
    method: 'POST',
    url: parsed.url,
    headers: parsed.headers,
    body: bodyObj,
    auth
  };
}

/** 从请求头派生鉴权方式（仅用于摘要/校验） */
function inferAuthKind(headers: Record<string, string>): CurlAuthKind {
  const authHeader = headers['authorization'];
  if (authHeader) {
    if (/^Bearer\s+/i.test(authHeader)) return 'bearer';
    if (/^Basic\s+/i.test(authHeader)) return 'basic';
    return 'api_key';
  }
  if (headers['x-api-key'] || headers['api-key'] || headers['x-goog-api-key']) return 'api_key';
  return 'none';
}

/** 构建脱敏摘要：只含 host/path/请求头名/字段名/model/鉴权方式/是否有凭据，不含值 */
export function buildConnectionSummary(tpl: CurlTemplate): ModelConnectionSummary {
  const parsedUrl = new URL(tpl.url);
  const bodyFields = Object.keys(tpl.body).slice(0, 64);
  return {
    method: tpl.method,
    host: parsedUrl.host,
    path: parsedUrl.pathname,
    headers: Object.keys(tpl.headers).slice(0, CURL_HEADER_MAX_COUNT),
    body_fields: bodyFields,
    model: typeof tpl.body.model === 'string' ? tpl.body.model : '',
    auth: tpl.auth,
    has_credential: tpl.auth !== 'none'
  };
}
