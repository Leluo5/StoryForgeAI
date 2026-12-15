import type { MigrationInterface, QueryRunner } from 'typeorm';

// M3c-6 T18：节拍表落树 —— 只扩两条 CHECK，不动数据（节拍表落树设计 §4.1–§4.3）
//   plot_generation_drafts.source += 'template'
//   plot_nodes.origin += 'template'
//
// 【约束名】设计 §4.3 要求不硬编码旧约束名：原迁移用内联 CHECK，实际名称由 PostgreSQL
// 自动生成（plot_generation_drafts_source_check 等）。这里用 DO 块按「表 + 列」查找
// contype='c' 的约束并动态 DROP，再建显式命名的新约束。
//
// 【down 策略（§九 / B-13）】不直接恢复旧 CHECK，也不自动吞掉 template 存量：
//   检测到 source='template' 的草稿或 origin='template' 的节点即 RAISE EXCEPTION 拒绝回滚，
//   提示先执行清理 SQL。清理 SQL：
//     UPDATE plot_generation_drafts SET source='outline' WHERE source='template';
//     UPDATE plot_nodes SET origin='manual' WHERE origin='template';
//   清理后再次执行 down 即成功。
export class PlotTemplateApply1762800000400 implements MigrationInterface {
  name = 'PlotTemplateApply1762800000400';

  private async dropColumnCheck(queryRunner: QueryRunner, table: string, column: string): Promise<void> {
    await queryRunner.query(`
      DO $$
      DECLARE c record;
      BEGIN
        FOR c IN
          SELECT conname FROM pg_constraint
          WHERE conrelid = '${table}'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) LIKE '%${column}%'
        LOOP
          EXECUTE format('ALTER TABLE ${table} DROP CONSTRAINT %I', c.conname);
        END LOOP;
      END $$;
    `);
  }

  async up(queryRunner: QueryRunner): Promise<void> {
    await this.dropColumnCheck(queryRunner, 'plot_generation_drafts', 'source');
    await queryRunner.query(`
      ALTER TABLE plot_generation_drafts
        ADD CONSTRAINT ck_plot_generation_drafts_source
        CHECK (source IN ('outline','novel_text','template'))
    `);

    await this.dropColumnCheck(queryRunner, 'plot_nodes', 'origin');
    await queryRunner.query(`
      ALTER TABLE plot_nodes
        ADD CONSTRAINT ck_plot_nodes_origin
        CHECK (origin IN ('manual','derivation','outline','novel_text','import','template'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      DECLARE n integer;
      BEGIN
        SELECT count(*) INTO n FROM plot_generation_drafts WHERE source = 'template';
        IF n > 0 THEN
          RAISE EXCEPTION 'PLOT_TEMPLATE_DOWN_DRAFT_PRESENT: % 条 template 草稿未清理，请先执行清理 SQL', n;
        END IF;
        SELECT count(*) INTO n FROM plot_nodes WHERE origin = 'template';
        IF n > 0 THEN
          RAISE EXCEPTION 'PLOT_TEMPLATE_DOWN_NODE_PRESENT: % 个 template 节点未清理，请先执行清理 SQL', n;
        END IF;
      END $$;
    `);

    await this.dropColumnCheck(queryRunner, 'plot_generation_drafts', 'source');
    await queryRunner.query(`
      ALTER TABLE plot_generation_drafts
        ADD CONSTRAINT ck_plot_generation_drafts_source
        CHECK (source IN ('outline','novel_text'))
    `);

    await this.dropColumnCheck(queryRunner, 'plot_nodes', 'origin');
    await queryRunner.query(`
      ALTER TABLE plot_nodes
        ADD CONSTRAINT ck_plot_nodes_origin
        CHECK (origin IN ('manual','derivation','outline','novel_text','import'))
    `);
  }
}
