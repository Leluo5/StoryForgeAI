import type { MigrationInterface, QueryRunner } from 'typeorm';

// ============================================================================
// M3c-5 知识库增强 · T02 标签表重建（双域单表）
// 设计见 docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.1 / §2.3 / §5.1
//
// 【序号偏差说明】
//   02 技术方案 §1.4 原定 1762000000000，但该时间戳已被 CharacterProfileCards1762000000000
//   （apps/api/src/database/migrations/1762000000000-character-profile-cards.ts）占用，
//   TypeORM 迁移以时间戳排序并要求唯一，故本迁移改用 1762100000000，
//   文件名 1762100000000-knowledge-tag-v2.ts、类名 KnowledgeTagV2Migration1762100000000。
//
// 【迁移步骤（单事务）】
//   1. 建 knowledge_tags_v2（§2.1 DDL：全部 CHECK + merged_into_id 自引用 FK）
//   2. 分域：旧 library_scope='global' → author；旧 'work' 且 name_key 命中系统词表 → author；
//      其余 'work' 保留作品域且 work_id 非空
//   3. 去重：作者域 (owner_id,name_key)、作品域 (work_id,name_key) 各保留最早 created_at 一条；
//      slug = name_key；同时把 old_id→new_id 关系持久化到 knowledge_tag_v2_migration_map
//   4. 备份旧关联到 knowledge_tag_v2_entry_tag_backup（供 down 无损恢复）
//   5. 用映射重写 knowledge_entry_tags.tag_id，同 (entry_id,new_tag_id) 冲突保留一条
//   6. 删旧外键、删旧表、把 knowledge_tags_v2 重命名为 knowledge_tags，重建外键
//   7. 重建两条部分唯一索引与两条查询索引
//   8. 作者域补齐 42 个系统标签（已有同名只更新 category/is_system），ANALYZE
//
// 【down】用持久化映射把知识标签还原为旧结构（id,owner_id,library_scope,work_id,name,name_key,
//   created_at,updated_at）与旧唯一约束；按映射 + 旧关联备份还原 knowledge_entry_tags。
//   去重被合并掉的旧标签在 up 时已合并，属设计内损失（down 恢复全部旧标签行与旧关联行）。
// ============================================================================

// 系统词表（与 apps/api/scripts/knowledge-tag-dry-run.ts 的 SYSTEM_TAG_NAMES、
// docs/02-技术与架构/knowledge-prompts/tagDictionary.ts 的 SYSTEM_TAG_SEEDS 对齐）
// 42 个；slug 使用 name（CJK 无空格，归一化后即同名）
const SYSTEM_TAG_SEEDS: Array<{ name: string; category: string }> = [
  { name: '玄幻', category: 'theme' },
  { name: '仙侠', category: 'theme' },
  { name: '都市', category: 'theme' },
  { name: '科幻', category: 'theme' },
  { name: '历史', category: 'theme' },
  { name: '军事', category: 'theme' },
  { name: '游戏', category: 'theme' },
  { name: '悬疑', category: 'theme' },
  { name: '言情', category: 'theme' },
  { name: '奇幻', category: 'theme' },
  { name: '反转', category: 'element' },
  { name: '救赎', category: 'element' },
  { name: '穿越', category: 'element' },
  { name: '重生', category: 'element' },
  { name: '系统', category: 'element' },
  { name: '权谋', category: 'element' },
  { name: '甜宠', category: 'element' },
  { name: '虐心', category: 'element' },
  { name: '群像', category: 'element' },
  { name: '单女主', category: 'element' },
  { name: '单男主', category: 'element' },
  { name: '三幕结构', category: 'craft' },
  { name: '英雄之旅', category: 'craft' },
  { name: '伏笔', category: 'craft' },
  { name: '悬念', category: 'craft' },
  { name: '对话', category: 'craft' },
  { name: '环境描写', category: 'craft' },
  { name: '节奏', category: 'craft' },
  { name: '视角', category: 'craft' },
  { name: '燃', category: 'mood' },
  { name: '压抑', category: 'mood' },
  { name: '治愈', category: 'mood' },
  { name: '荒诞', category: 'mood' },
  { name: '浪漫', category: 'mood' },
  { name: '紧张', category: 'mood' },
  { name: '幽默', category: 'mood' },
  { name: '可引用', category: 'usage' },
  { name: '待拆解', category: 'usage' },
  { name: '灵感源', category: 'usage' },
  { name: '对标', category: 'usage' },
  { name: '核心设定', category: 'usage' },
  { name: '已归档', category: 'usage' }
];

const SYSTEM_TAG_SLUGS = SYSTEM_TAG_SEEDS.map((seed) => seed.name);

// 生成 (slug, name, category) 常量值列表；内容来自静态白名单，不拼用户输入
const SEED_VALUES_SQL = SYSTEM_TAG_SEEDS.map(
  (seed) => `('${seed.name}', '${seed.name}', '${seed.category}')`
).join(', ');

// 旧表「分域 + 按域聚合」公共子查询：c 为带 new_scope 的旧标签
const CLASSIFIED_SQL = `
  SELECT t.id, t.owner_id, t.work_id, t.name, t.name_key, t.library_scope,
         t.created_at, t.updated_at,
         CASE
           WHEN t.library_scope = 'global' THEN 'author'
           WHEN t.library_scope = 'work' AND t.name_key = ANY($1::text[]) THEN 'author'
           ELSE 'work'
         END AS new_scope
  FROM knowledge_tags t
`;

export class KnowledgeTagV2Migration1762100000000 implements MigrationInterface {
  name = 'KnowledgeTagV2Migration1762100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 幂等清理：避免上一次演练残留（正式仅执行一次）
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tags_v2 CASCADE');
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_migration_map CASCADE');
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_entry_tag_backup CASCADE');
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_et_scratch CASCADE');

    // ---- 1. 新表（§2.1 DDL）----
    await queryRunner.query(`
      CREATE TABLE knowledge_tags_v2 (
        id uuid PRIMARY KEY,
        owner_id uuid NOT NULL,
        scope varchar(8) NOT NULL DEFAULT 'author',
        work_id uuid,
        slug varchar(40) NOT NULL,
        name varchar(40) NOT NULL,
        category varchar(16) NOT NULL DEFAULT 'custom',
        description varchar(200),
        is_system boolean NOT NULL DEFAULT false,
        is_pinned boolean NOT NULL DEFAULT false,
        status varchar(16) NOT NULL DEFAULT 'active',
        merged_into_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ck_knowledge_tag_scope CHECK (scope IN ('author','work')),
        CONSTRAINT ck_knowledge_tag_scope_work CHECK (
          (scope = 'author' AND work_id IS NULL)
          OR (scope = 'work' AND work_id IS NOT NULL)
        ),
        CONSTRAINT ck_knowledge_tag_system_scope CHECK (NOT is_system OR scope = 'author'),
        CONSTRAINT ck_knowledge_tag_category CHECK (
          category IN ('theme','element','craft','mood','usage','entity','custom')
        ),
        CONSTRAINT ck_knowledge_tag_status CHECK (status IN ('active','disabled','merged')),
        CONSTRAINT fk_knowledge_tag_merged FOREIGN KEY (merged_into_id)
          REFERENCES knowledge_tags_v2(id) ON DELETE SET NULL
      )
    `);

    // ---- 2/3. 分域 + 去重，生成每个域组的代表行 ----
    // 使用普通临时用途表（不用 TEMP ... ON COMMIT DROP：直调 up() 时无外层事务会立即被删）
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_group_scratch');
    await queryRunner.query(`
      CREATE TABLE knowledge_tag_v2_group_scratch (
        new_id uuid PRIMARY KEY,
        owner_id uuid NOT NULL,
        new_scope varchar(8) NOT NULL,
        domain_id uuid NOT NULL,
        name_key varchar(40) NOT NULL,
        name varchar(40) NOT NULL,
        created_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL
      )
    `);
    await queryRunner.query(
      `
      INSERT INTO knowledge_tag_v2_group_scratch (new_id, owner_id, new_scope, domain_id, name_key, name, created_at, updated_at)
      SELECT gen_random_uuid(), r.owner_id, r.new_scope, r.domain_id, r.name_key, r.name, r.created_at, r.updated_at
      FROM (
        SELECT c.owner_id, c.new_scope,
               CASE WHEN c.new_scope = 'author' THEN c.owner_id ELSE c.work_id END AS domain_id,
               c.name_key, c.name, c.created_at, c.updated_at,
               row_number() OVER (
                 PARTITION BY c.new_scope,
                   CASE WHEN c.new_scope = 'author' THEN c.owner_id ELSE c.work_id END,
                   c.name_key
                 ORDER BY c.created_at ASC, c.id ASC
               ) AS rn
        FROM (${CLASSIFIED_SQL}) c
      ) r
      WHERE r.rn = 1
      `,
      [SYSTEM_TAG_SLUGS]
    );

    // ---- 3b. old_id → new_id 映射持久化（down 依赖）----
    await queryRunner.query(`
      CREATE TABLE knowledge_tag_v2_migration_map (
        old_id uuid PRIMARY KEY,
        new_id uuid NOT NULL,
        is_primary boolean NOT NULL,
        owner_id uuid NOT NULL,
        old_scope varchar(8) NOT NULL,
        old_work_id uuid,
        old_name varchar(40) NOT NULL,
        old_name_key varchar(40) NOT NULL,
        old_created_at timestamptz NOT NULL,
        old_updated_at timestamptz NOT NULL
      )
    `);
    await queryRunner.query(
      `
      INSERT INTO knowledge_tag_v2_migration_map
        (old_id, new_id, is_primary, owner_id, old_scope, old_work_id,
         old_name, old_name_key, old_created_at, old_updated_at)
      SELECT r.id, g.new_id, (r.rn = 1), r.owner_id, r.library_scope, r.work_id,
             r.name, r.name_key, r.created_at, r.updated_at
      FROM (
        SELECT c.*, row_number() OVER (
                 PARTITION BY c.new_scope,
                   CASE WHEN c.new_scope = 'author' THEN c.owner_id ELSE c.work_id END,
                   c.name_key
                 ORDER BY c.created_at ASC, c.id ASC
               ) AS rn
        FROM (${CLASSIFIED_SQL}) c
      ) r
      JOIN knowledge_tag_v2_group_scratch g
        ON g.new_scope = r.new_scope
       AND g.name_key = r.name_key
       AND g.domain_id = CASE WHEN r.new_scope = 'author' THEN r.owner_id ELSE r.work_id END
      `,
      [SYSTEM_TAG_SLUGS]
    );

    // ---- 4. 写入新表 ----
    await queryRunner.query(`
      INSERT INTO knowledge_tags_v2
        (id, owner_id, scope, work_id, slug, name, category, description,
         is_system, is_pinned, status, merged_into_id, created_at, updated_at)
      SELECT g.new_id,
             g.owner_id,
             g.new_scope,
             CASE WHEN g.new_scope = 'work' THEN g.domain_id ELSE NULL END,
             g.name_key,
             g.name,
             'custom',
             NULL,
             false, false, 'active', NULL,
             g.created_at, g.updated_at
      FROM knowledge_tag_v2_group_scratch g
    `);

    // ---- 4b. 备份旧关联（down 无损恢复）----
    await queryRunner.query(`
      CREATE TABLE knowledge_tag_v2_entry_tag_backup (
        entry_id uuid NOT NULL,
        tag_id uuid NOT NULL,
        created_at timestamptz NOT NULL,
        PRIMARY KEY (entry_id, tag_id)
      )
    `);
    await queryRunner.query(
      'INSERT INTO knowledge_tag_v2_entry_tag_backup (entry_id, tag_id, created_at) SELECT entry_id, tag_id, created_at FROM knowledge_entry_tags'
    );

    // ---- 5. 先移除指向旧表的外键，用映射重建关联；同 (entry,new_tag) 冲突保留一条 ----
    // 不能直接 UPDATE tag_id：同一 entry 的多个旧 id 可能映射到同一 new_id，
    // 单语句 UPDATE 会逐行触发主键冲突，故先落 scratch 表去重再回灌。
    await this.dropEntryTagForeignKey(queryRunner);
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_et_scratch');
    await queryRunner.query(`
      CREATE TABLE knowledge_tag_v2_et_scratch (
        entry_id uuid NOT NULL,
        tag_id uuid NOT NULL,
        created_at timestamptz NOT NULL,
        PRIMARY KEY (entry_id, tag_id)
      )
    `);
    await queryRunner.query(`
      INSERT INTO knowledge_tag_v2_et_scratch (entry_id, tag_id, created_at)
      SELECT et.entry_id, m.new_id, MIN(et.created_at)
      FROM knowledge_entry_tags et
      JOIN knowledge_tag_v2_migration_map m ON m.old_id = et.tag_id
      GROUP BY et.entry_id, m.new_id
    `);
    await queryRunner.query('DELETE FROM knowledge_entry_tags');
    await queryRunner.query(`
      INSERT INTO knowledge_entry_tags (entry_id, tag_id, created_at)
      SELECT entry_id, tag_id, created_at FROM knowledge_tag_v2_et_scratch
    `);
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_et_scratch');

    // ---- 6. 删旧表、重命名、重建外键 ----
    await queryRunner.query('DROP TABLE knowledge_tags');
    await queryRunner.query('ALTER TABLE knowledge_tags_v2 RENAME TO knowledge_tags');
    await queryRunner.query(
      'ALTER TABLE knowledge_tags RENAME CONSTRAINT knowledge_tags_v2_pkey TO knowledge_tags_pkey'
    );
    await queryRunner.query(`
      ALTER TABLE knowledge_entry_tags
      ADD CONSTRAINT fk_knowledge_entry_tags_tag
      FOREIGN KEY (tag_id) REFERENCES knowledge_tags(id) ON DELETE CASCADE
    `);

    // ---- 7. 索引（§2.3）：两条部分唯一索引 + 两条查询索引 ----
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_knowledge_tag_author ON knowledge_tags (owner_id, slug) WHERE scope = 'author'`
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_knowledge_tag_work ON knowledge_tags (work_id, slug) WHERE scope = 'work'`
    );
    await queryRunner.query(
      'CREATE INDEX idx_knowledge_tag_owner_scope ON knowledge_tags (owner_id, scope, category, status)'
    );
    await queryRunner.query(
      'CREATE INDEX idx_knowledge_tag_work_status ON knowledge_tags (work_id, status)'
    );

    // ---- 8. 作者域补齐系统标签；已有同名只更新 category/is_system ----
    await queryRunner.query(`
      INSERT INTO knowledge_tags
        (id, owner_id, scope, work_id, slug, name, category, description,
         is_system, is_pinned, status, merged_into_id, created_at, updated_at)
      SELECT gen_random_uuid(), o.owner_id, 'author', NULL, s.slug, s.name, s.category, NULL,
             true, false, 'active', NULL, now(), now()
      FROM (SELECT DISTINCT owner_id FROM knowledge_tags) o
      CROSS JOIN (VALUES ${SEED_VALUES_SQL}) AS s(slug, name, category)
      WHERE NOT EXISTS (
        SELECT 1 FROM knowledge_tags t
         WHERE t.owner_id = o.owner_id AND t.scope = 'author' AND t.slug = s.slug
      )
    `);
    await queryRunner.query(`
      UPDATE knowledge_tags t
      SET is_system = true, category = s.category
      FROM (VALUES ${SEED_VALUES_SQL}) AS s(slug, name, category)
      WHERE t.scope = 'author' AND t.slug = s.slug
        AND (t.is_system IS DISTINCT FROM true OR t.category IS DISTINCT FROM s.category)
    `);

    await queryRunner.query('ANALYZE knowledge_tags');
    await queryRunner.query('ANALYZE knowledge_entry_tags');
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_group_scratch');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // 1. 先移除指向新 knowledge_tags 的外键
    await this.dropEntryTagForeignKey(queryRunner);

    const mapRows: Array<{ r: string | null }> = await queryRunner.query(
      `SELECT to_regclass('public.knowledge_tag_v2_migration_map')::text AS r`
    );
    const hasMap = Boolean(mapRows[0]?.r);
    const hasBackup = Boolean(
      (
        await queryRunner.query(
          `SELECT to_regclass('public.knowledge_tag_v2_entry_tag_backup')::text AS r`
        )
      )[0]?.r
    );

    if (hasMap) {
      // 关联回写到「主」旧 id
      await queryRunner.query(`
        UPDATE knowledge_entry_tags et
        SET tag_id = m.old_id
        FROM knowledge_tag_v2_migration_map m
        WHERE m.new_id = et.tag_id AND m.is_primary
      `);
      // 清掉指向新系统标签（无旧映射）的关联
      await queryRunner.query(`
        DELETE FROM knowledge_entry_tags
        WHERE tag_id NOT IN (SELECT old_id FROM knowledge_tag_v2_migration_map)
      `);
      // 还原 up 时被去重合并掉的原始关联
      if (hasBackup) {
        await queryRunner.query(`
          INSERT INTO knowledge_entry_tags (entry_id, tag_id, created_at)
          SELECT b.entry_id, b.tag_id, b.created_at
          FROM knowledge_tag_v2_entry_tag_backup b
          ON CONFLICT (entry_id, tag_id) DO NOTHING
        `);
      }
      await this.dedupeEntryTags(queryRunner);
    } else {
      // 兜底：映射缺失时按新表结构直译回旧结构（id 保持不变），仅清掉系统标签关联
      await queryRunner.query(`
        DELETE FROM knowledge_entry_tags et
        USING knowledge_tags t
        WHERE t.id = et.tag_id AND t.is_system = true
      `);
    }

    // 2. 重建旧表
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tags_old CASCADE');
    await queryRunner.query(`
      CREATE TABLE knowledge_tags_old (
        id uuid PRIMARY KEY,
        owner_id uuid NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
        library_scope varchar(8) NOT NULL CHECK (library_scope IN ('global','work')),
        work_id uuid REFERENCES works(id) ON DELETE CASCADE,
        name varchar(40) NOT NULL,
        name_key varchar(40) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((library_scope = 'global' AND work_id IS NULL) OR (library_scope = 'work' AND work_id IS NOT NULL))
      )
    `);
    if (hasMap) {
      await queryRunner.query(`
        INSERT INTO knowledge_tags_old
          (id, owner_id, library_scope, work_id, name, name_key, created_at, updated_at)
        SELECT old_id, owner_id, old_scope, old_work_id, old_name, old_name_key,
               old_created_at, old_updated_at
        FROM knowledge_tag_v2_migration_map
      `);
    } else {
      await queryRunner.query(`
        INSERT INTO knowledge_tags_old
          (id, owner_id, library_scope, work_id, name, name_key, created_at, updated_at)
        SELECT id, owner_id,
               CASE WHEN scope = 'author' THEN 'global' ELSE 'work' END,
               work_id, name, slug, created_at, updated_at
        FROM knowledge_tags
      `);
    }

    // 3. 替换为新表名并重建旧索引与外键
    await queryRunner.query('DROP TABLE knowledge_tags');
    await queryRunner.query('ALTER TABLE knowledge_tags_old RENAME TO knowledge_tags');
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_knowledge_tag_global ON knowledge_tags (owner_id, name_key) WHERE library_scope = 'global'`
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_knowledge_tag_work ON knowledge_tags (work_id, name_key) WHERE library_scope = 'work'`
    );
    await queryRunner.query(
      'CREATE INDEX idx_knowledge_tags_list ON knowledge_tags (owner_id, library_scope, work_id, name)'
    );
    await queryRunner.query(`
      ALTER TABLE knowledge_entry_tags
      ADD CONSTRAINT fk_knowledge_entry_tags_tag
      FOREIGN KEY (tag_id) REFERENCES knowledge_tags(id) ON DELETE CASCADE
    `);

    // 4. 清理迁移辅助表
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_migration_map');
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_entry_tag_backup');
    await queryRunner.query('DROP TABLE IF EXISTS knowledge_tag_v2_group_scratch');
  }

  // 动态定位并删除 knowledge_entry_tags → knowledge_tags 的外键（基迁移外键名自动生成）
  private async dropEntryTagForeignKey(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      DECLARE c text;
      BEGIN
        SELECT conname INTO c
          FROM pg_constraint
         WHERE conrelid = 'knowledge_entry_tags'::regclass
           AND contype = 'f'
           AND confrelid = 'knowledge_tags'::regclass;
        IF c IS NOT NULL THEN
          EXECUTE format('ALTER TABLE knowledge_entry_tags DROP CONSTRAINT %I', c);
        END IF;
      END $$;
    `);
  }

  private async dedupeEntryTags(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM knowledge_entry_tags a
      USING knowledge_entry_tags b
      WHERE a.ctid > b.ctid
        AND a.entry_id = b.entry_id
        AND a.tag_id = b.tag_id
    `);
  }
}
