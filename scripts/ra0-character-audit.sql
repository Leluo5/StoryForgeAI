-- RA-0 角色档案与身份映射数据审计
-- 用途：在 RA-0 T01 执行，确认存量规模、role_id 匹配率、未匹配清单与字段长度风险。
-- 运行（Bash）：psql "$DATABASE_URL" -f scripts/ra0-character-audit.sql
-- 运行（Windows PowerShell）：psql $env:DATABASE_URL -f scripts/ra0-character-audit.sql
-- 说明：全部为只读查询，不写业务表；结果用于 T01 审计报告，不直接作为迁移依据。

-- ---------------------------------------------------------------------------
-- 1. characters 总量、同名与身份长度
-- ---------------------------------------------------------------------------
SELECT
  count(*) AS total_characters,
  count(DISTINCT work_id) AS total_works,
  count(*) - count(DISTINCT (work_id, name_key)) AS duplicate_name_rows,
  count(*) FILTER (WHERE char_length(identity) > 80) AS identity_over_80
FROM characters;

-- 按作品看同名分布（只列前 20 个作品，避免大结果）
SELECT
  work_id,
  count(*) AS total,
  count(*) - count(DISTINCT name_key) AS duplicate_names
FROM characters
GROUP BY work_id
ORDER BY total DESC
LIMIT 20;

-- 角色状态分布
SELECT status, count(*) AS total
FROM characters
GROUP BY status
ORDER BY total DESC;

-- ---------------------------------------------------------------------------
-- 2. role_agent_bindings 是否能直接对上 characters
-- 说明：该表当前无 INSERT，若 total = 0 可直接判为半死兼容表。
-- ---------------------------------------------------------------------------
SELECT
  count(*) AS total_bindings,
  count(c.id) AS matched,
  count(*) - count(c.id) AS unmatched
FROM role_agent_bindings b
LEFT JOIN characters c
  ON c.id = b.role_id AND c.work_id = b.project_id;

-- ---------------------------------------------------------------------------
-- 3. flow_progress 是否能直接对上 characters
-- 说明：该表当前仅懒创建，若 total = 0 可暂不处理主键。
-- ---------------------------------------------------------------------------
SELECT
  count(*) AS total_progress,
  count(c.id) AS matched,
  count(*) - count(c.id) AS unmatched
FROM flow_progress f
LEFT JOIN characters c
  ON c.id = f.role_id AND c.work_id = f.project_id;

-- ---------------------------------------------------------------------------
-- 4. ai_agents.role_id 匹配率
-- 说明：这是活路径，unresolved 必须为 0 或有明确人工处理记录，才可开 G4。
-- ---------------------------------------------------------------------------
SELECT
  count(*) AS total_agents_with_role,
  count(*) FILTER (WHERE c.id IS NOT NULL) AS matched_direct,
  count(*) FILTER (WHERE c.id IS NULL AND cm.id IS NOT NULL) AS matched_legacy,
  count(*) FILTER (WHERE c.id IS NULL AND cm.id IS NULL) AS unresolved
FROM ai_agents a
LEFT JOIN characters c
  ON c.id = a.role_id AND c.work_id = a.project_id
LEFT JOIN legacy_id_map m
  ON m.domain = 'character' AND m.legacy_id = a.role_id::text
LEFT JOIN characters cm
  ON cm.id = m.new_id AND cm.work_id = a.project_id
WHERE a.role_id IS NOT NULL;

-- 未匹配清单（最多 200 条，方便人工处理；如含敏感名称，导出后脱敏）
SELECT
  a.id,
  a.name,
  a.kind,
  a.project_id,
  a.role_id
FROM ai_agents a
LEFT JOIN characters c
  ON c.id = a.role_id AND c.work_id = a.project_id
LEFT JOIN legacy_id_map m
  ON m.domain = 'character' AND m.legacy_id = a.role_id::text
LEFT JOIN characters cm
  ON cm.id = m.new_id AND cm.work_id = a.project_id
WHERE a.role_id IS NOT NULL
  AND c.id IS NULL
  AND cm.id IS NULL
ORDER BY a.created_at ASC
LIMIT 200;

-- ---------------------------------------------------------------------------
-- 5. 知识库 character 条目规模与字段长度
-- 说明：global 条目 name > 60 或 identity > 80 时，链接必须要求作品覆盖或拒绝。
-- ---------------------------------------------------------------------------
SELECT
  library_scope,
  structure_status,
  count(*) AS total,
  count(*) FILTER (WHERE structured IS NULL) AS null_structured,
  count(*) FILTER (WHERE char_length(structured->>'name') > 60) AS name_over_60,
  count(*) FILTER (WHERE char_length(structured->>'identity') > 80) AS identity_over_80
FROM knowledge_entries
WHERE entry_type = 'character'
  AND deleted_at IS NULL
GROUP BY library_scope, structure_status
ORDER BY library_scope, structure_status;

-- 全局 character 条目按名称/身份长度的明细（只列超限行）
SELECT
  id,
  title,
  char_length(structured->>'name') AS name_length,
  char_length(structured->>'identity') AS identity_length
FROM knowledge_entries
WHERE entry_type = 'character'
  AND deleted_at IS NULL
  AND library_scope = 'global'
  AND (char_length(structured->>'name') > 60 OR char_length(structured->>'identity') > 80)
ORDER BY name_length DESC NULLS LAST
LIMIT 200;

-- ---------------------------------------------------------------------------
-- 6. legacy_id_map character 域覆盖率
-- 说明：mapped_to_existing_character 应等于 mappings；否则存在映射指向不存在的角色。
-- ---------------------------------------------------------------------------
SELECT
  count(*) AS mappings,
  count(c.id) AS mapped_to_existing_character
FROM legacy_id_map m
LEFT JOIN characters c ON c.id = m.new_id
WHERE m.domain = 'character';

-- ---------------------------------------------------------------------------
-- 7. ai_agents kind 分布（帮助判断 role_agent 是否真的在使用）
-- ---------------------------------------------------------------------------
SELECT
  kind,
  count(*) AS total,
  count(role_id) AS with_role_id
FROM ai_agents
GROUP BY kind
ORDER BY total DESC;

-- ---------------------------------------------------------------------------
-- 判读提示
-- 1) role_agent_bindings / flow_progress total=0：可确认半死，不在 RA-0 重建主键。
-- 2) ai_agents.unresolved > 0：不得开 G4；先人工映射或补 legacy_id_map。
-- 3) 知识库 character name_over_60 / identity_over_80 > 0：链接时必须要求作品覆盖。
-- 4) duplicate_name_rows 高：禁止用姓名做批量回填；只能用 id 或 legacy_id_map。
-- 5) legacy_id_map mapped_to_existing_character < mappings：先修映射，再回填。
-- ---------------------------------------------------------------------------