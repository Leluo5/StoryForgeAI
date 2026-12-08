-- ============================================================================
-- RA-0 T06：ai_agents.character_id 回填（可重跑、幂等）
--
-- 口径与迁移 1762200000000 ③ 完全一致：direct → legacy_id_map → merged，
-- 只回填能证明的角色身份，绝不按姓名重新猜测（任务规划 T06 / 技术方案 §3.6、§7.2）。
--
-- 映射消费：以 legacy_id_map（domain='character'）为真源执行；
--   T01 产出的 RA-0-角色映射表.csv（100 行）即该域数据的导出视图，
--   末尾第 5 段核对两侧行数一致（csv_rows = map_rows）。
--
-- 用法（开发库）：
--   Get-Content scripts\ra0-agent-character-backfill.sql -Raw |
--     docker compose -f infra/docker-compose.yml exec -T postgres psql -U storyforge -d storyforge -v ON_ERROR_STOP=1
--
-- 注意：
--   - 第 1 段 WHERE character_id IS NULL 守卫保证幂等，可反复执行；
--   - T01 基线 role_id 全空 → 预期 0 行受影响；生产上线后按 T01 遗留 #1 重跑；
--   - 第 4 段未匹配清单在每次执行后输出，新写入未匹配（仅写 role_id）也会落进该清单，
--     人工处理后须在 RA-0-回填报告.md 登记（G4：未匹配为 0 或有处理记录）。
-- ============================================================================

\set ON_ERROR_STOP on

-- ── 1) 回填前计数 ──────────────────────────────────────────────────────────
SELECT 'before' AS phase,
       count(*)                              AS role_agents_with_role,
       count(character_id)                   AS filled,
       count(*) - count(character_id)        AS unfilled
FROM ai_agents
WHERE role_id IS NOT NULL;

-- ── 2) 三段回填（幂等：仅处理 character_id IS NULL 的行）────────────────────

-- ① direct：characters.id = role_id 且同作品、非 merged
UPDATE ai_agents a
SET character_id = c.id
FROM characters c
WHERE a.role_id IS NOT NULL
  AND a.character_id IS NULL
  AND c.id = a.role_id
  AND c.work_id = a.project_id
  AND c.status <> 'merged';

-- ② legacy_id_map（domain='character'）→ characters，同作品校验
UPDATE ai_agents a
SET character_id = cm.id
FROM legacy_id_map m
JOIN characters cm ON cm.id = m.new_id
WHERE a.role_id IS NOT NULL
  AND a.character_id IS NULL
  AND m.domain = 'character'
  AND m.legacy_id = a.role_id::text
  AND cm.work_id = a.project_id;

-- ③ merged：解析到 merged_into_id 目标行（目标仍存在）
UPDATE ai_agents a
SET character_id = c.merged_into_id
FROM characters c
WHERE a.role_id IS NOT NULL
  AND a.character_id IS NULL
  AND c.id = a.role_id
  AND c.work_id = a.project_id
  AND c.status = 'merged'
  AND c.merged_into_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM characters t WHERE t.id = c.merged_into_id);

-- ── 3) 回填后计数 ──────────────────────────────────────────────────────────
SELECT 'after' AS phase,
       count(*)                              AS role_agents_with_role,
       count(character_id)                   AS filled,
       count(*) - count(character_id)        AS unfilled
FROM ai_agents
WHERE role_id IS NOT NULL;

-- ── 4) 未匹配清单（人工处理入口；输出须登记到 RA-0-回填报告.md）─────────────
SELECT a.id,
       a.name,
       a.kind,
       a.project_id,
       a.role_id
FROM ai_agents a
WHERE a.role_id IS NOT NULL
  AND a.character_id IS NULL
ORDER BY a.created_at;

-- ── 5) 与 T01 映射 CSV 交叉核对（两边应相等：csv_rows = map_rows）──────────
SELECT count(*) AS map_rows
FROM legacy_id_map
WHERE domain = 'character';
