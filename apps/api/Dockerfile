# M6 T01/T02 · StoryForge API / worker 共用镜像（同一产物，不同启动命令）
# 构建上下文必须是仓库根：
#   docker build -f apps/api/Dockerfile -t storyforge-api:<sha> .
#   api:      node apps/api/dist/main.js
#   worker:   node apps/api/dist/worker.js
#   migrate:  node apps/api/dist/database/run-migrations.js
# 说明：契约包必须先于 api 构建；镜像标签使用 git sha（M6 02 §1.2）。
FROM node:22.16.0-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN corepack enable && corepack prepare pnpm@10.12.4 --activate
WORKDIR /app

# ── 依赖层：只拷贝清单，最大化缓存命中；argon2 等原生依赖需要 node-gyp 工具链 ──
FROM base AS deps
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY scripts/repair-workspace-links.mjs scripts/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/editor-schema/package.json packages/editor-schema/
COPY packages/ui/package.json packages/ui/
RUN pnpm install --frozen-lockfile --config.engine-strict=false

# ── 构建层：契约先行，再构建 api（产出 dist/main.js、dist/worker.js、dist/database/run-migrations.js） ──
FROM deps AS build
COPY . .
RUN pnpm --filter @storyforge/contracts build \
 && pnpm --filter @storyforge/api build

# ── 运行层：生产依赖 + dist；非 root 运行 ──
FROM base AS runner
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/editor-schema/package.json ./packages/editor-schema/package.json
# 运行时可解析的 editor-schema：源码包 exports 指向 .ts（供 Vite/tsx），Node 生产不能加载；
# 用 api 构建时一并编译出的 CJS 产物做局部替身（优先于 /app/node_modules 的源码软链）。
COPY --from=build /app/apps/api/dist/packages/editor-schema/src ./apps/api/dist/node_modules/@storyforge/editor-schema
RUN printf '%s' '{"name":"@storyforge/editor-schema","version":"0.0.0","main":"index.js"}' \
      > ./apps/api/dist/node_modules/@storyforge/editor-schema/package.json \
 && mkdir -p ./data/uploads ./data/character-avatars ./data/knowledge-backups ./data/work-backups \
 && chown -R node:node ./apps/api/dist ./data
USER node
EXPOSE 3002
# 产物结构说明：api 编译时包含 docs/ 提示词与 editor-schema 源码，
# tsc 以仓库根为 rootDir，因此入口在 dist/apps/api/src/（与 package.json start:* 一致）。
CMD ["node", "apps/api/dist/apps/api/src/main.js"]
