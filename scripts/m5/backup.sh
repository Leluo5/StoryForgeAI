#!/usr/bin/env bash
# M5 T07：PostgreSQL 基础备份（自定义格式 + manifest 校验和）。
# 用法：M5_DATABASE_URL=postgresql://... scripts/m5/backup.sh [输出目录]
# 产物：storyforge-<UTC时间>.dump + .manifest.json（时间、大小、SHA-256、迁移数、LSN）。
# 说明：WAL 连续归档由实例配置负责（archive_mode=on + archive_command），见部署手册；
#       本脚本只负责每日/每周/每月的基础备份与可校验产物。
set -euo pipefail

: "${M5_DATABASE_URL:?请设置 M5_DATABASE_URL}"
BACKUP_DIR="${1:-${M5_BACKUP_DIR:-./backups}}"
mkdir -p "$BACKUP_DIR"

name="storyforge-$(date -u +%Y%m%dT%H%M%SZ)"
dump="$BACKUP_DIR/$name.dump"
manifest="$BACKUP_DIR/$name.manifest.json"

echo "[backup] 开始 $name"
pg_dump --dbname="$M5_DATABASE_URL" --format=custom --no-owner --file="$dump"

sha256="$(sha256sum "$dump" | awk '{print $1}')"
size="$(stat -c%s "$dump")"
migrations="$(psql "$M5_DATABASE_URL" -tAc 'SELECT count(*) FROM migrations' 2>/dev/null || echo unknown)"
lsn="$(psql "$M5_DATABASE_URL" -tAc 'SELECT pg_current_wal_lsn()' 2>/dev/null || echo unknown)"
database="$(psql "$M5_DATABASE_URL" -tAc 'SELECT current_database()' 2>/dev/null || echo unknown)"

cat > "$manifest" <<JSON
{
  "created_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "database": "$database",
  "file": "$(basename "$dump")",
  "bytes": $size,
  "sha256": "$sha256",
  "migrations": "$migrations",
  "wal_lsn": "$lsn",
  "retention": "7d"
}
JSON

echo "[backup] 完成 $dump（$size bytes，sha256=$sha256，迁移=$migrations）"
echo "$dump"
