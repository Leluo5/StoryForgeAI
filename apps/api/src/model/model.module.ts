import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ModelEntity } from '../database/model.entity';
import { ModelBindingEntity } from '../database/model-binding.entity';
import { ModelConnectionEntity } from '../database/model-connection.entity';
import { AuditLogEntity } from '../database/audit-log.entity';
import { ModelController } from './model.controller';
import { ModelBindingController } from './model-binding.controller';
import { ModelCurlController } from './model-curl.controller';
import { ModelService } from './model.service';
import { ModelBindingService } from './model-binding.service';
import { ModelResolutionService } from './model-resolution.service';
import { ModelExecutionResolver } from './model-execution.resolver';
import { ModelConnectionService } from './model-connection.service';
import { ModelSecretService } from './model-secret.service';
import { ModelLegacyReportService } from './model-legacy-report.service';
import { AuthModule } from '../auth/auth.module';
import { AuditService } from '../revision/audit.service';
import { env } from '../config/env';

/**
 * 模型配置中心模块（/ai-models + /ai-model-bindings + /ai-models/curl）。
 * 依赖鉴权（SessionGuard → AuthModule）；导出 ModelService / ModelBindingService /
 * ModelResolutionService / ModelConnectionService / ModelSecretService 供后续执行层（P3）复用。
 * P0：模型 CRUD 审计；P1：模型绑定与解析（ai_model_bindings + effective 预览）；
 * P1b：cURL 模型连接（CurlParser + ModelSecretService + ai_model_connections + 导入接口）。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ModelEntity, ModelBindingEntity, ModelConnectionEntity, AuditLogEntity]), AuthModule],
  controllers: [ModelController, ModelBindingController, ModelCurlController],
  providers: [
    ModelService,
    ModelBindingService,
    ModelResolutionService,
    ModelExecutionResolver,
    ModelConnectionService,
    ModelLegacyReportService,
    AuditService,
    {
      provide: ModelSecretService,
      useFactory: () =>
        new ModelSecretService({
          MODEL_CONFIG_ENC_KEY: env.MODEL_CONFIG_ENC_KEY,
          MODEL_CONFIG_ENC_KEY_VERSION: env.MODEL_CONFIG_ENC_KEY_VERSION,
          MODEL_CONFIG_ENC_OLD_KEYS: env.MODEL_CONFIG_ENC_OLD_KEYS
        })
    }
  ],
  exports: [
    ModelService,
    ModelBindingService,
    ModelResolutionService,
    ModelExecutionResolver,
    ModelConnectionService,
    ModelSecretService,
    ModelLegacyReportService
  ]
})
export class ModelModule {}
