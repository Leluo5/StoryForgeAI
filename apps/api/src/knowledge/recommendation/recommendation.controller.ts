// M-Rec-1 T04 推荐 API 端点
// 依据：docs/04-功能交付档案/M-Rec-1-智能推荐/02-技术方案.md §五 接口与契约
// 路由：POST /api/v1/works/:workId/recommend、POST /api/v1/works/:workId/recommend/events
// W20 T03 负反馈：POST/DELETE /api/v1/works/:workId/recommendations/:entryId/feedback、
//                  POST /api/v1/works/:workId/recommendations/feedback/reset
// fail-open：事件 5xx 不影响主路径（D02）

import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import {
  recommendContextSchema,
  recommendEventsRequestSchema,
  recommendFeedbackRequestSchema
} from '@storyforge/contracts';
import type {
  RecommendContext,
  RecommendEventsRequest,
  RecommendFeedbackRequest,
  RecommendResponse,
  RecommendEventsResponse
} from '@storyforge/contracts';
import { SessionGuard } from '../../auth/session.guard';
import { CsrfGuard } from '../../auth/csrf.guard';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../../common/http';
import { env } from '../../config/env';
import { RuntimeFlagsService } from '../../runtime-flags/runtime-flags.service';
import { RecommendationService } from './recommendation.service';
import { RecommendationEventsService } from './recommendation-events.service';
import { RecommendationFeedbackService } from './recommendation-feedback.service';
import { DataSource } from 'typeorm';

/** 开关关闭时端点 404（同 CHARACTER_DUET 口径，技术方案 §八、D12） */
export const RECOMMENDATION_DISABLED = 'RECOMMENDATION_DISABLED';

/** 简单内存限流：同作者 1 req/s（技术方案 §四） */
const rateLimitMap = new Map<string, number>();

function checkRateLimit(authorId: string): boolean {
  const now = Date.now();
  const last = rateLimitMap.get(authorId) ?? 0;
  if (now - last < 1000) return false;
  rateLimitMap.set(authorId, now);
  return true;
}

/** 清空限流（测试用） */
export function clearRateLimit(): void {
  rateLimitMap.clear();
}

// 全局前缀由 configureApp 的 setGlobalPrefix('api/v1') 提供，controller 只写相对路径
//（否则实际路由变成 /api/v1/api/v1/works/...，接口整体 404）。全库仅此约定，勿重复加前缀。
@Controller('works')
export class RecommendationController {
  constructor(
    @Inject(RecommendationService) private readonly recommendation: RecommendationService,
    @Inject(RecommendationEventsService) private readonly events: RecommendationEventsService,
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(RecommendationFeedbackService) private readonly feedback: RecommendationFeedbackService,
    /** 批次 4：RECOMMENDATION_V1 运行态开关；缺省注入（单测直接 new）时回落 env 直读 */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {}

  /** 批次 4（灰度计划 §三）：改走运行态判定；关闭态仍 404 + RECOMMENDATION_DISABLED */
  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = this.runtimeFlags
      ? await this.runtimeFlags.isEnabled('RECOMMENDATION_V1', {
          authorId: request.author.id,
          workId
        })
      : env.RECOMMENDATION_V1;
    if (!enabled) {
      throw new NotFoundException({
        code: RECOMMENDATION_DISABLED,
        message: '智能推荐未启用'
      });
    }
  }

  /**
   * 获取推荐候选列表
   * POST /api/v1/works/:workId/recommend
   */
  @Post(':workId/recommend')
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  async getRecommendations(
    @Req() req: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(recommendContextSchema)) body: RecommendContext
  ): Promise<RecommendResponse> {
    await this.assertEnabled(req, workId);
    const authorId = req.author.id;

    // 验证作品归属（跨作品 404）
    const work = await this.dataSource.query(
      `SELECT id FROM works WHERE id = $1 AND author_id = $2 LIMIT 1`,
      [workId, authorId]
    );
    if (!work || (work as unknown[]).length === 0) {
      throw new NotFoundException('作品不存在');
    }

    // 限流（不阻断，只标记）
    checkRateLimit(authorId);

    // fail-open：推荐失败返回空列表
    try {
      return await this.recommendation.recommend(authorId, workId, body);
    } catch (e) {
      return {
        req_id: body.req_id ?? null,
        items: [],
        pool_size: 0,
        degraded: true,
        reasons: ['one_hop_failed'],
        empty_reason: null
      };
    }
  }

  /**
   * 批量上报行为事件
   * POST /api/v1/works/:workId/recommend/events
   * fail-open：事件失败返回 degraded=true，HTTP 仍 200（D10）
   */
  @Post(':workId/recommend/events')
  @UseGuards(SessionGuard, CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async reportEvents(
    @Req() req: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(recommendEventsRequestSchema)) body: RecommendEventsRequest
  ): Promise<RecommendEventsResponse> {
    await this.assertEnabled(req, workId);
    const authorId = req.author.id;

    // 验证作品归属
    const work = await this.dataSource.query(
      `SELECT id FROM works WHERE id = $1 AND author_id = $2 LIMIT 1`,
      [workId, authorId]
    );
    if (!work || (work as unknown[]).length === 0) {
      throw new NotFoundException('作品不存在');
    }

    const result = await this.events.record(authorId, workId, body.events);

    return {
      recorded: result.recorded,
      rejected: result.rejected,
      degraded: result.degraded
    };
  }

  /**
   * 提交负反馈（三档：not_interested / irrelevant / already_known）
   * POST /api/v1/works/:workId/recommendations/:entryId/feedback
   * 只降权不屏蔽、不删条目；写入失败 fail-open（degraded=true、weight=1）。
   */
  @Post(':workId/recommendations/:entryId/feedback')
  @UseGuards(SessionGuard, CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async submitFeedback(
    @Req() req: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('entryId') entryId: string,
    @Body(new ZodValidationPipe(recommendFeedbackRequestSchema)) body: RecommendFeedbackRequest
  ) {
    await this.assertEnabled(req, workId);
    const result = await this.feedback.submit(req.author.id, workId, entryId, body.reason);
    return ok(req, result);
  }

  /**
   * 撤销该条目最新一条负反馈
   * DELETE /api/v1/works/:workId/recommendations/:entryId/feedback
   * 无记录 → 404 RECOMMEND_FEEDBACK_NOT_FOUND。
   */
  @Delete(':workId/recommendations/:entryId/feedback')
  @UseGuards(SessionGuard, CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async revokeFeedback(
    @Req() req: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('entryId') entryId: string
  ) {
    await this.assertEnabled(req, workId);
    const result = await this.feedback.revoke(req.author.id, workId, entryId);
    return ok(req, result);
  }

  /**
   * 恢复默认偏好：清空该作者该作品全部负反馈
   * POST /api/v1/works/:workId/recommendations/feedback/reset
   */
  @Post(':workId/recommendations/feedback/reset')
  @UseGuards(SessionGuard, CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async resetFeedback(@Req() req: AuthenticatedRequest, @Param('workId') workId: string) {
    await this.assertEnabled(req, workId);
    const result = await this.feedback.reset(req.author.id, workId);
    return ok(req, result);
  }
}
