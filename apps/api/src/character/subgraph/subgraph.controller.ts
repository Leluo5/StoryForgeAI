import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import { subgraphRequestSchema, type SubgraphRequest } from '@storyforge/contracts';
import { SessionGuard } from '../../auth/session.guard';
import { CsrfGuard } from '../../auth/csrf.guard';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../../common/http';
import { SubgraphService } from './subgraph.service';

// M3c-7 T07 预览接口（技术方案 §7.1、任务规划 T07）
// POST /works/:workId/subgraph/preview：返回节点、边、渲染文本与 meta；
// 参数由 subgraphRequestSchema 校验（越界 → 422），跨作品 → 404（D11）。

@Controller()
@UseGuards(SessionGuard)
export class SubgraphController {
  constructor(@Inject(SubgraphService) private readonly subgraph: SubgraphService) {}

  @Post('works/:workId/subgraph/preview')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async preview(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(subgraphRequestSchema)) input: SubgraphRequest
  ) {
    return ok(request, await this.subgraph.build(request.author.id, workId, input));
  }
}
