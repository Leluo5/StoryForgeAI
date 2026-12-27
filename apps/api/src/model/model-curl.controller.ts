import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  Req,
  ServiceUnavailableException,
  UnprocessableEntityException,
  UseGuards
} from '@nestjs/common';
import type { CurlModelImportRequest, CurlModelReplaceRequest } from '@storyforge/contracts';
import { curlModelImportRequestSchema, curlModelReplaceRequestSchema, curlModelPreviewRequestSchema } from '@storyforge/contracts';
import type { CurlModelPreviewRequest } from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { CurlImportError, ModelConnectionService } from './model-connection.service';

/**
 * cURL 模型连接（模型配置中心 P1b）：
 * - POST /ai-models/curl/preview     解析 cURL 并返回脱敏摘要与拟创建字段；不落库、不发请求
 * - POST /ai-models/curl             解析并创建 cURL 模型目录条目与连接；不创建任何层级绑定
 * - PUT  /ai-models/:modelId/curl    显式替换已有 cURL 条目的模板与凭据；保留条目元数据
 * 写操作均挂 SessionGuard + CsrfGuard；接口绝不返回完整模板/鉴权头值/API Key/请求体内容。
 */
@Controller()
@UseGuards(SessionGuard)
export class ModelCurlController {
  constructor(
    @Inject(ModelConnectionService) private readonly connectionService: ModelConnectionService
  ) {}

  // ── 预览（不落库、不发请求）──

  @Post('ai-models/curl/preview')
  @HttpCode(HttpStatus.OK)
  async preview(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(curlModelPreviewRequestSchema)) body: CurlModelPreviewRequest
  ) {
    try {
      return ok(request, this.connectionService.preview(body.curl));
    } catch (error) {
      throw mapCurlError(error);
    }
  }

  // ── 导入（建模型目录条目 + 连接，不创建绑定）──

  @Post('ai-models/curl')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async import(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(curlModelImportRequestSchema)) body: CurlModelImportRequest
  ) {
    try {
      return ok(request, await this.connectionService.import(request.author.id, body));
    } catch (error) {
      throw mapCurlError(error);
    }
  }

  // ── 替换（已有 cURL 条目更新模板与凭据）──

  @Put('ai-models/:modelId/curl')
  @UseGuards(CsrfGuard)
  async replace(
    @Req() request: AuthenticatedRequest,
    @Param('modelId') modelId: string,
    @Body(new ZodValidationPipe(curlModelReplaceRequestSchema)) body: CurlModelReplaceRequest
  ) {
    try {
      return ok(request, await this.connectionService.replace(request.author.id, modelId, body));
    } catch (error) {
      throw mapCurlError(error);
    }
  }
}

/** cURL 导入错误 → 结构化 HTTP 异常（error.details.code 承载业务码） */
function mapCurlError(error: unknown): never {
  if (error instanceof CurlImportError) {
    switch (error.code) {
      case 'MODEL_ENCRYPTION_NOT_CONFIGURED':
        throw new ServiceUnavailableException({ code: error.code, message: error.message });
      case 'CURL_PARSE_FAILED':
      case 'CURL_PROTOCOL_UNSUPPORTED':
      case 'CURL_ENDPOINT_BLOCKED':
        throw new UnprocessableEntityException({ code: error.code, message: error.message });
    }
  }
  throw error;
}
