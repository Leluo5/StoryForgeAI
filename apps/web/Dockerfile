# M6 T01/T03 · Web 镜像：Vite 构建产物 + nginx 同源反代 /api
# 构建上下文必须是仓库根：
#   docker build -f apps/web/Dockerfile -t storyforge-web:<sha> .
FROM node:22.16.0-bookworm-slim AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN corepack enable && corepack prepare pnpm@10.12.4 --activate
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY scripts/repair-workspace-links.mjs scripts/
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
COPY packages/contracts/package.json packages/contracts/
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/editor-schema/package.json packages/editor-schema/
COPY packages/ui/package.json packages/ui/
RUN pnpm install --frozen-lockfile --config.engine-strict=false

COPY . .
RUN pnpm --filter @storyforge/contracts build \
 && pnpm --filter @storyforge/web build

# ── 运行层：nginx 托管静态产物并反代 /api（同源，避免跨域与 cookie 问题） ──
FROM nginx:1.27-alpine AS runner
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
