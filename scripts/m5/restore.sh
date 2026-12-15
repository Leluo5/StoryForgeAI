#!/usr/bin/env bash
# M5 T07：从基础备份恢复（校验 manifest → 建库 → pg_restore → 完整性与迁移版本检查）。
# 用法：M5_RESTORE_DATABASE_URL=postgresql://.../storyforge_m5_restore scripts/m5/restore.sh <dump>
# 安全：目标库名必须以 _restore / _test 结尾，避免误覆盖生产库。
set -euo pipefail

: "${M5_RESTORE_DATABASE_URL:?请设置 M5_RESTORE_DATABASE_URL}"
dump="${1:?请提供备份文件路径}"
[[ -f "$dump" ]] || { echo "[restore] 备份不存在：$dump" >&2; exit 1; }

db="${M5_RESTORE_DATABASE_URL##*/}"
db="${db%%\?*}"
case "$db" in
  *_restore|*_test) ;;
  *) echo "[restore] 拒绝恢复到非演练库：$db（库名需以 _restore 或 _test 结尾）" >&2; exit 1 ;;
esac

manifest="${dump%.dump}.manifest.json"
if [[ -f "$manifest" ]]; then
  expected="$(sed -n 's/.*"sha256": "\([0-9a-f]\{64\}\)".*/\1/p' "$manifest")"
  actual="$(sha256sum "$dump" | awk '{print $1}')"
  if [[ -n "$expected" && "$expected" != "$actual" ]]; then
    echo "[restore] 校验和不匹配：manifest=$expected actual=$actual" >&2
    exit 1
  fi
  echo "[restore] manifest 校验通过（$actual）"
else
  echo "[restore] 警告：未找到 manifest，跳过校验和" >&2
fi

maint="${M5_RESTORE_DATABASE_URL%/*}/postgres"
echo "[restore] 重建目标库 $db"
psql "$maint" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$db\"" >/dev/null
psql "$maint" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$db\"" >/dev/null

started=$(date +%s%3N)
pg_restore --dbname="$M5_RESTORE_DATABASE_URL" --no-owner --no-privileges "$dump"
restored_ms=$(( $(date +%s%3N) - started ))
echo "[restore] 数据恢复完成（${restored_ms}ms）"

echo "[restore] 完整性检查"
psql "$M5_RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
SELECT 'migrations' AS metric, count(*)::text AS value FROM migrations
UNION ALL SELECT 'works', count(*)::text FROM works
UNION ALL SELECT 'volumes', count(*)::text FROM volumes
UNION ALL SELECT 'chapters', count(*)::text FROM chapters
UNION ALL SELECT 'characters', count(*)::text FROM characters
UNION ALL SELECT 'knowledge_entries', count(*)::text FROM knowledge_entries
UNION ALL SELECT 'plot_nodes', count(*)::text FROM plot_nodes;

-- 孤儿检查：应为 0
SELECT 'orphan_chapters' AS metric, count(*)::text AS value FROM chapters c LEFT JOIN works w ON w.id = c.work_id WHERE w.id IS NULL
UNION ALL SELECT 'orphan_volumes', count(*)::text FROM volumes v LEFT JOIN works w ON w.id = v.work_id WHERE w.id IS NULL
UNION ALL SELECT 'orphan_chapters_volume', count(*)::text FROM chapters c LEFT JOIN volumes v ON v.id = c.volume_id WHERE v.id IS NULL;

-- 抽样跨表查询（发布前恢复验收要求）
SELECT w.title, count(c.id) AS chapters
FROM works w LEFT JOIN chapters c ON c.work_id = w.id
GROUP BY w.id, w.title ORDER BY chapters DESC LIMIT 3;
SQL

echo "[restore] 恢复完成：$db（${restored_ms}ms）"
