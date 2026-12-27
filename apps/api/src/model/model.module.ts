import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ModelEntity } from '../database/model.entity';
import { AuditLogEntity } from '../database/audit-log.entity';
import { ModelController } from './model.controller';
import { ModelService } from './model.service';
import { AuthModule } from '../auth/auth.module';
import { AuditService } from '../revision/audit.service';

/**
 * 模型管理模块（/ai-models）。
 * 依赖鉴权（SessionGuard → AuthModule）；导出 ModelService 供后续调用方复用。
 * P0：模型 CRUD 审计（AuditService 直接提供，与 ai-task.module 同模式）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ModelEntity, AuditLogEntity]), AuthModule],
  controllers: [ModelController],
  providers: [ModelService, AuditService],
  exports: [ModelService]
})
export class ModelModule {}
