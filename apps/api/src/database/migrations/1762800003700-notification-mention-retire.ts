import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 07 治理域批次 2 T2.1（D-8=A）：无生产者的通知类型 `mention` 下线。
 *
 * 背景：`notifications.type` 的 CHECK 里带着 `mention`（评论 @ 提及），但全仓没有任何写入路径
 * 会产生该类型；前端通知中心却给它留了「提及」标签，等于永远不触发的死枚举。
 * 本迁移先清掉历史 `mention` 行，再把 CHECK 收紧到三种有生产者的类型：
 *   assign / task_result（TodoService）、system（AuthService 自动注册留存通知）。
 *
 * 数据影响：仅删除 `type='mention'` 的通知行（派生数据，无生产者即无业务价值）；
 * 账号、作品、审计、待办、评论不受影响。down 只恢复 CHECK 取值，被删的行不可恢复。
 */
export class NotificationMentionRetire1762800003700 implements MigrationInterface {
  name = 'NotificationMentionRetire1762800003700';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DELETE FROM notifications WHERE type = \'mention\'');
    await queryRunner.query('ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check');
    await queryRunner.query(
      'ALTER TABLE notifications ADD CONSTRAINT notifications_type_check '
      + 'CHECK (type IN (\'assign\',\'task_result\',\'system\'))'
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check');
    await queryRunner.query(
      'ALTER TABLE notifications ADD CONSTRAINT notifications_type_check '
      + 'CHECK (type IN (\'mention\',\'assign\',\'task_result\',\'system\'))'
    );
  }
}
