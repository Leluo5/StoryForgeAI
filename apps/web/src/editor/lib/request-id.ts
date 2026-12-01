/**
 * 幂等请求 id（UUID v4）：选区 AI 任务与「再生成」共用。
 * 优先 crypto.randomUUID；非安全上下文（旧浏览器）退化为随机模板，保证格式稳定 36 位。
 */
export function createRequestId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    const value = char === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}
