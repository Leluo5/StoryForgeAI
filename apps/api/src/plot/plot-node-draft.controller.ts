import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import { plotNodeDraftRequestSchema } from '@storyforge/contracts';
import { CsrfGuard } from '../auth/csrf.guard';
import { SessionGuard } from '../auth/session.guard';
import { ok, type AuthenticatedRequest } from '../common/http';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import { PLOT_NODE_DRAFT_DISABLED, PlotNodeDraftService } from './plot-node-draft.service';

type PlotNodeDraftRequest = z.infer<typeof plotNodeDraftRequestSchema>;

// W17 T08 节点到正文接口（剧情强化设计 §五）：
//   POST /works/:workId/plot-tree/nodes/:nodeId/draft  创建 scope='chapter' 起草任务
// 结果进入 M-Ed-2 修订集，接受后由修订接受事务回写锚点（来源 draft），拒绝无副作用。
// 开关 PLOT_NODE_DRAFT 默认关：关闭时端点 404，既有剧情读写与修订链路不受影响。
@Controller()
@UseGuards(SessionGuard)
export class PlotNodeDraftController {
  constructor(@Inject(PlotNodeDraftService) private readonly drafts: PlotNodeDraftService) {}

  private assertEnabled(): void {
    if (!env.PLOT_NODE_DRAFT) {
      throw new NotFoundException({
        code: PLOT_NODE_DRAFT_DISABLED,
        message: '节点起草功能未开启'
      });
    }
  }

  @Post('works/:workId/plot-tree/nodes/:nodeId/draft')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async createDraft(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('nodeId') nodeId: string,
    @Body(new ZodValidationPipe(plotNodeDraftRequestSchema)) input: PlotNodeDraftRequest
  ) {
    this.assertEnabled();
    return ok(request, await this.drafts.createDraft(request.author.id, workId, nodeId, input));
  }
}
