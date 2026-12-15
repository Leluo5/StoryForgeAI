#!/usr/bin/env bash
# M5 T07：备份→恢复到演练库→完整性比对，记录 T0–T3 与 RTO。
# 用法：M5_DATABASE_URL=postgresql://.../storyforge_test \
#       M5_RESTORE_DATABASE_URL=postgresql://.../storyforge_m5_restore \
#       scripts/m5/drill-backup-restore.sh
# 产物：test-results/m5/backup-restore.json（供 M5-08/M5-09 报告引用）
set -euo pipefail

: "${M5_DATABASE_URL:?请设置 M5_DATABASE_URL}"
: "${M5_RESTORE_DATABASE_URL:?请设置 M5_RESTORE_DATABASE_URL}"
out_dir="test-results/m5"
backup_dir="$out_dir/backups"
mkdir -p "$backup_dir"

T0=$(date +%s%3N)
echo "[drill] T0 开始（备份源库）"
dump="$(bash scripts/m5/backup.sh "$backup_dir" | tail -n 1)"
T1=$(date +%s%3N)
echo "[drill] T1 备份完成：$dump"

bash scripts/m5/restore.sh "$dump"
T2=$(date +%s%3N)
echo "[drill] T2 恢复完成"

tables=(works volumes chapters characters knowledge_entries plot_nodes)
mismatch=0
for table in "${tables[@]}"; do
  src="$(psql "$M5_DATABASE_URL" -tAc "SELECT count(*) FROM $table")"
  dst="$(psql "$M5_RESTORE_DATABASE_URL" -tAc "SELECT count(*) FROM $table")"
  echo "[drill] $table: 源=$src 恢复=$dst"
  [[ "$src" == "$dst" ]] || mismatch=$((mismatch + 1))
done
migrations_src="$(psql "$M5_DATABASE_URL" -tAc 'SELECT count(*) FROM migrations')"
migrations_dst="$(psql "$M5_RESTORE_DATABASE_URL" -tAc 'SELECT count(*) FROM migrations')"
echo "[drill] migrations: 源=$migrations_src 恢复=$migrations_dst"
[[ "$migrations_src" == "$migrations_dst" ]] || mismatch=$((mismatch + 1))

orphans="$(psql "$M5_RESTORE_DATABASE_URL" -tAc 'SELECT count(*) FROM chapters c LEFT JOIN works w ON w.id = c.work_id WHERE w.id IS NULL')"
T3=$(date +%s%3N)
rto_ms=$((T3 - T0))

cat > "$out_dir/backup-restore.json" <<JSON
{
  "generated_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "backup": "$dump",
  "t0_start_ms": 0,
  "t1_backup_ms": $((T1 - T0)),
  "t2_restore_ms": $((T2 - T1)),
  "t3_verify_ms": $((T3 - T2)),
  "rto_ms": $rto_ms,
  "rto_target_ms": 1800000,
  "row_count_mismatches": $mismatch,
  "orphan_chapters": $orphans,
  "migrations": { "source": "$migrations_src", "restored": "$migrations_dst" },
  "pass": $([[ "$mismatch" -eq 0 && "$orphans" -eq 0 ]] && echo true || echo false)
}
JSON

echo "[drill] T3 校验完成：RTO ${rto_ms}ms，不一致 $mismatch，孤儿章节 $orphans"
if [[ "$mismatch" -ne 0 || "$orphans" -ne 0 ]]; then
  echo "[drill] 失败：存在数据不一致，见 $out_dir/backup-restore.json" >&2
  exit 1
fi
if [[ "${M5_KEEP_RESTORE:-0}" != "1" ]]; then
  db="${M5_RESTORE_DATABASE_URL##*/}"
  maint="${M5_RESTORE_DATABASE_URL%/*}/postgres"
  psql "$maint" -c "DROP DATABASE IF EXISTS \"${db%%\?*}\"" >/dev/null
  echo "[drill] 已清理演练库（M5_KEEP_RESTORE=1 可保留）"
fi
