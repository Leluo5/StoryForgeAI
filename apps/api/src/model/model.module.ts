import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ModelEntity } from '../database/model.entity';
import { ModelBindingEntity } from '../database/model-binding.entity';
import { AuditLogEntity } from '../database/audit-log.entity';
import { ModelController } from './model.controller';
import { ModelBindingController } from './model-binding.controller';
import { ModelService } from './model.service';
import { ModelBindingService } from './model-binding.service';
import { ModelResolutionService } from './model-resolution.service';
import { AuthModule } from '../auth/auth.module';
import { AuditService } from '../revision/audit.service';

/**
 * 模型配置中心模块（/ai-models + /ai-model-bindings）。
 * 依赖鉴权（SessionGuard → AuthModule）；导出 ModelService / ModelBindingService /
 * ModelResolutionService 供后续执行层（P3）复用。
 * P0：模型 CRUD 审计（AuditService 直接提供，与 ai-task.module 同模式）。
 * P1：模型绑定与解析（ai_model_bindings + effective 预览）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ModelEntity, ModelBindingEntity, AuditLogEntity]), AuthModule],
  controllers: [ModelController, ModelBindingController],
  providers: [ModelService, ModelBindingService, ModelResolutionService, AuditService],
  exports: [ModelService, ModelBindingService, ModelResolutionService]
})
export class ModelModule {}
