-- M3c-5 标签迁移回滚（T01 dry-run 生成，2026-12-03T00:34:32.778Z）
-- 备份表：knowledge_tags_backup_20261203_083432（8 行）
-- 注意：完整回滚还需执行 T02 迁移的 down() 以把 knowledge_entry_tags.tag_id 反向映射；
--       本脚本仅负责恢复 knowledge_tags 表结构与数据。
BEGIN;
DROP TABLE IF EXISTS knowledge_tags CASCADE;
ALTER TABLE "knowledge_tags_backup_20261203_083432" RENAME TO knowledge_tags;
COMMIT;
