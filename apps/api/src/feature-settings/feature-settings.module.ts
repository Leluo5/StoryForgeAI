import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { SiteConfigEntity } from '../database/site-config.entity';
import { RevisionModule } from '../revision/revision.module';
import { FeatureSettingsController } from './feature-settings.controller';
import { FeatureSettingsService } from './feature-settings.service';

// W28 功能常量与设置面板模块：注册表在 @storyforge/contracts，覆盖值存 site_config.feature_settings。
// 依赖 RevisionModule 的 AuditService（写审计 target_type='site_config'）。
@Module({
  imports: [TypeOrmModule.forFeature([SiteConfigEntity]), AuthModule, RevisionModule],
  providers: [FeatureSettingsService],
  controllers: [FeatureSettingsController],
  exports: [FeatureSettingsService]
})
export class FeatureSettingsModule {}
