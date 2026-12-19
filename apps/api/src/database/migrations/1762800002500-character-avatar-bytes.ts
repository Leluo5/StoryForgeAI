import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * W28 P1 #14：角色头像体积上限对齐注册表 `character.avatar_max_mb`
 * （默认 1MB、注册表 max/hard_max 10MB）。
 *
 * 背景：原 `character_avatar_assets` 的表内 CHECK 固定 `byte_size <= 1048576`（1MB），
 * 作者把上限调到 1MB 以上时，服务端校验通过但落库被 CHECK 拒绝。
 * 这里只把库层硬顶放宽到注册表上限 10MB；实际体积仍由
 * `CharacterAvatarService.generate` 按作者生效值校验（缺省 1MB，行为不变）。
 *
 * 回滚注意：若已存在 >1MB 的行，down 会因 CHECK 校验失败；需先清理/缩容这些行再回滚。
 */
export class CharacterAvatarBytes1762800002500 implements MigrationInterface {
  name = 'CharacterAvatarBytes1762800002500';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE character_avatar_assets DROP CONSTRAINT character_avatar_assets_byte_size_check'
    );
    await queryRunner.query(
      `ALTER TABLE character_avatar_assets
         ADD CONSTRAINT character_avatar_assets_byte_size_check
         CHECK (byte_size > 0 AND byte_size <= 10485760)`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE character_avatar_assets DROP CONSTRAINT character_avatar_assets_byte_size_check'
    );
    await queryRunner.query(
      `ALTER TABLE character_avatar_assets
         ADD CONSTRAINT character_avatar_assets_byte_size_check
         CHECK (byte_size > 0 AND byte_size <= 1048576)`
    );
  }
}
