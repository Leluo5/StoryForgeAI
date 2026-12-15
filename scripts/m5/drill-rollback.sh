#!/usr/bin/env bash
# M5 T08：应用回滚演练（预发/沙箱）。构建两个 release（A=上一版、B=当前版），
# 先激活 B 并冒烟，再从 B 回滚到 A，记录 T0–T3、耗时与迁移版本不变。
# 用法：M5_DATABASE_URL=... M5_REDIS_URL=... scripts/m5/drill-rollback.sh
# 产物：test-results/m5/rollback-drill.json
set -euo pipefail

: "${M5_DATABASE_URL:?请设置 M5_DATABASE_URL}"
: "${M5_REDIS_URL:?请设置 M5_REDIS_URL}"
export M5_RELEASE_ROOT="${M5_RELEASE_ROOT:-test-results/m5/releases}"
export M5_HEALTH_URL="${M5_HEALTH_URL:-http://127.0.0.1:3006/api/v1/health}"
export PORT="${PORT:-3006}"
export NODE_ENV=test
export DATABASE_URL="$M5_DATABASE_URL"
export REDIS_URL="$M5_REDIS_URL"
export WEB_ORIGIN="${WEB_ORIGIN:-http://127.0.0.1:5173}"
export M5_SMOKE_EMAIL="${AUTHOR_EMAIL:-author@example.com}"
export M5_SMOKE_PASSWORD="${AUTHOR_PASSWORD:-storyforge123}"
mkdir -p "$M5_RELEASE_ROOT" test-results/m5

echo "[drill] 创建 release A/B 快照"
bash scripts/m5/release.sh create release-a >/dev/null
bash scripts/m5/release.sh create release-b >/dev/null

migrations_before="$(psql "$M5_DATABASE_URL" -tAc 'SELECT count(*) FROM migrations')"

T0=$(date +%s%3N)
bash scripts/m5/rollback.sh activate release-b >/dev/null
T1=$(date +%s%3N)
echo "[drill] T1 当前版 B 激活并通过健康检查/登录冒烟（$((T1 - T0))ms）"

sleep 2
T2=$(date +%s%3N)
bash scripts/m5/rollback.sh activate release-a >/dev/null
T3=$(date +%s%3N)
rollback_ms=$((T3 - T2))
echo "[drill] T3 回滚到 A 完成（${rollback_ms}ms）"

migrations_after="$(psql "$M5_DATABASE_URL" -tAc 'SELECT count(*) FROM migrations')"
bash scripts/m5/rollback.sh stop >/dev/null

migration_unchanged=false
[[ "$migrations_before" == "$migrations_after" ]] && migration_unchanged=true
pass=false
[[ "$migration_unchanged" == "true" && "$rollback_ms" -le 600000 ]] && pass=true

cat > test-results/m5/rollback-drill.json <<JSON
{
  "generated_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "releases": ["release-a", "release-b"],
  "t0_start_ms": 0,
  "t1_activate_ms": $((T1 - T0)),
  "t2_decision_offset_ms": $((T2 - T1)),
  "rollback_ms": $rollback_ms,
  "rollback_target_ms": 600000,
  "migrations_before": "$migrations_before",
  "migrations_after": "$migrations_after",
  "migration_unchanged": $migration_unchanged,
  "smoke": "login 200",
  "pass": $pass
}
JSON

echo "[drill] 回滚演练完成：${rollback_ms}ms（门槛 600000ms），迁移版本未回退=$migration_unchanged，pass=$pass"
