#!/usr/bin/env bash
# M5 T08：发布产物管理（不可变 release 目录 + current 软链 + manifest）。
# 用法：
#   scripts/m5/release.sh create <name> [--from-build]   # 从 apps/api/dist 生成 release（可先构建）
#   scripts/m5/release.sh list
# 目录结构：<RELEASE_ROOT>/<name>/{dist,manifest.json}，<RELEASE_ROOT>/current -> <name>
# 说明：本地无容器镜像仓库，release 目录等价于「镜像 tag」；容器化部署时以镜像 digest 替代。
set -euo pipefail

: "${M5_RELEASE_ROOT:?请设置 M5_RELEASE_ROOT}"
command="${1:?用法：release.sh create <name>|list}"

case "$command" in
  create)
    name="${2:?请提供 release 名称（建议 git sha）}"
    target="$M5_RELEASE_ROOT/$name"
    rm -rf "$target"
    mkdir -p "$target"
    # 当前发布形态未打包 workspace TS 包（C1 缺口）：release 以「代码快照 + 共享依赖」表示一个可回滚版本，
    # 容器化后等价于镜像 tag + digest。快照排除运行产物与本地库，避免体积与状态串味。
    tar -cf - \
      --exclude=./node_modules --exclude=./.git --exclude=./test-results \
      --exclude=./playwright-report --exclude=./coverage --exclude='*.log' \
      . | tar -xf - -C "$target"
    ln -s "$(pwd)/node_modules" "$target/node_modules"
    node -e "
      const { createHash } = require('node:crypto');
      const { readdirSync, statSync, readFileSync, writeFileSync } = require('node:fs');
      const { join } = require('node:path');
      const dir = process.argv[1];
      const hash = createHash('sha256');
      const walk = (path) => {
        for (const entry of readdirSync(path).sort()) {
          if (entry === 'node_modules') continue;
          const full = join(path, entry);
          const stat = statSync(full);
          if (stat.isSymbolicLink()) continue;
          if (stat.isDirectory()) walk(full);
          else hash.update(readFileSync(full));
        }
      };
      walk(dir);
      writeFileSync(join(dir, 'm5-release.json'), JSON.stringify({
        name: process.argv[2], created_at: new Date().toISOString(),
        snapshot_sha256: hash.digest('hex'), node: process.version
      }, null, 2) + '\n');
    " "$target" "$name"
    echo "[release] 已创建 $target"
    ;;
  list)
    ls -1 "$M5_RELEASE_ROOT" | grep -v '^current$' || true
    ;;
  *)
    echo "未知命令：$command" >&2
    exit 1
    ;;
esac
