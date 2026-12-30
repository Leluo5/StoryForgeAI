// api vitest 项目级 env 前置（setupFiles：每个测试文件运行前、worker 进程内执行）。
//
// 背景（BUG-2026-1230-03）：config/env.ts 在模块首次加载时固化 env 快照，
// vitest isolate: false + singleFork 下模块缓存跨测试文件存活。CI 分片内字母序
// 靠前的文件先加载 AppModule 时 MODEL_CONFIG_ENC_KEY 尚未设置（CI 无 .env），
// 无密钥快照被固化；model-curl.e2e-spec.ts 文件顶层的设置来不及生效，
// curl import 端点全部 503 MODEL_ENCRYPTION_NOT_CONFIGURED（本地单跑因首个
// 加载者就是自己而无法复现）。在此统一预置默认测试密钥，保证任何文件、任何
// 分片下 AppModule 首次加载时密钥均已就绪。
//
// 用 ||=：已显式设置的环境（本地 .env、个别文件顶层覆盖）保持不变。
const DEFAULT_TEST_ENC_KEY = Buffer.alloc(32, 3).toString('base64');
process.env.MODEL_CONFIG_ENC_KEY ||= DEFAULT_TEST_ENC_KEY;
process.env.MODEL_CONFIG_ENC_KEY_VERSION ||= '1';
