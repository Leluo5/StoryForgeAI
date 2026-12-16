#!/usr/bin/env bash
# M5 T08：应用回滚（切换 release + 重启 + 健康检查 + 冒烟），不触碰数据库迁移版本。
# 用法：
#   scripts/m5/rollback.sh activate <release-name>
#   scripts/m5/rollback.sh stop
# 环境：M5_RELEASE_ROOT、M5_HEALTH_URL（默认 http://127.0.0.1:3006/api/v1/health）、
#       可选 M5_SMOKE_EMAIL/M5_SMOKE_PASSWORD 做登录冒烟；M5_START_CMD 覆盖默认启动命令。
# 口径：回滚只切代码/配置，迁移只前向；需回退 schema 时走 M5 备份恢复流程。
set -euo pipefail

: "${M5_RELEASE_ROOT:?请设置 M5_RELEASE_ROOT}"
root="$(cd "$M5_RELEASE_ROOT" && pwd)"
health_url="${M5_HEALTH_URL:-http://127.0.0.1:3006/api/v1/health}"
pid_file="$root/api.pid"
log_file="$root/api.log"

stop_api() {
  if [[ -f "$pid_file" ]]; then
    pid="$(cat "$pid_file")"
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 50); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.2
      done
    fi
    rm -f "$pid_file"
  fi
}

wait_health() {
  for _ in $(seq 1 120); do
    if curl -sf "$health_url" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
  done
  echo "[rollback] 健康检查超时：$health_url" >&2
  return 1
}

smoke() {
  if [[ -z "${M5_SMOKE_EMAIL:-}" || -z "${M5_SMOKE_PASSWORD:-}" ]]; then
    echo "[rollback] 跳过登录冒烟（未提供 M5_SMOKE_EMAIL/M5_SMOKE_PASSWORD）"
    return 0
  fi
  code="$(curl -s -o /tmp/m5-smoke-login.json -w '%{http_code}' \
    -H 'content-type: application/json' \
    -d "{\"email\":\"$M5_SMOKE_EMAIL\",\"password\":\"$M5_SMOKE_PASSWORD\"}" \
    "${health_url%/health}/auth/login")"
  [[ "$code" == "200" ]] || { echo "[rollback] 登录冒烟失败：HTTP $code" >&2; return 1; }
  echo "[rollback] 登录冒烟通过"
}

command="${1:?用法：rollback.sh activate <release>|stop}"
case "$command" in
  activate)
    name="${2:?请提供 release 名称}"
    target="$root/$name"
    [[ -f "$target/apps/api/src/main.ts" ]] || { echo "[rollback] release 不完整：$target" >&2; exit 1; }
    stop_api
    rm -f "$root/current"
    ln -sfn "$target" "$root/current"
    echo "[rollback] 已切换到 $name，启动 API…"
    if [[ -n "${M5_START_CMD:-}" ]]; then
      nohup bash -c "$M5_START_CMD" >"$log_file" 2>&1 &
    else
      # 已知发布形态缺口（C1）：@storyforge/editor-schema 以 TS 源码导出，node 直跑编译产物不可行；
      # release 快照内用 tsx 运行其源码，切换 release 即切换代码版本。
      (
        cd "$root/current"
        exec node_modules/.bin/tsx --tsconfig apps/api/tsconfig.json apps/api/src/main.ts
      ) >"$log_file" 2>&1 &
    fi
    echo $! > "$pid_file"
    wait_health
    smoke
    echo "[rollback] $name 激活完成"
    ;;
  stop)
    stop_api
    echo "[rollback] API 已停止"
    ;;
  *)
    echo "未知命令：$command" >&2
    exit 1
    ;;
esac
