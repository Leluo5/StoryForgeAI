// M3c-3 知识库 T22 标签 4 端点（L3 接口层）+ M3c-5 T04 双域标签端点
// 依据：docs/04-功能交付档案/M3c-3-知识库/02-技术方案.md §4.2；03-任务规划.md T22
//       docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §3.1、§4
// 职责：标签端点的 controller + 权限（SessionGuard）+ CSRF 防护（写操作）+ 参数校验。
// 边界（L3 接口层）：只做编排与校验，业务逻辑全在 service，不写新业务逻辑。
// 审计在 service 层注入调用，controller 层不写审计。
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UseGuards
} from '@nestjs/common';
import {
  createTagBodySchema,
  knowledgeTagListQuerySchema,
  knowledgeTagSearchQuerySchema,
  mergeTagBodySchema,
  updateTagBodySchema
} from '@storyforge/contracts';
import type {
  CreateTagBody,
  KnowledgeTagListQuery,
  KnowledgeTagSearchQuery,
  MergeTagBody,
  UpdateTagBody
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { env } from '../config/env';
import {
  KnowledgeTagsService,
  type CreateDomainTagInput,
  type TagSearchInput,
  type UpdateDomainTagInput
} from './tags.service';

/** 开关关闭时新增能力的错误码（不改变旧端点行为） */
const TAG_V2_DISABLED = 'KNOWLEDGE_TAG_V2_DISABLED';

/**
 * 知识库标签接口层（M3c-3 v1.1 双层库口径 + M3c-5 T04 双域标签）。
 * 路由体系（均挂 SessionGuard，写操作额外 CsrfGuard），前缀 /api/v1/knowledge：
 * - GET    /tags                标签列表（含各标签条目数；旧行为不变）
 * - GET    /tags/search         标签搜索（分类分组 / 模糊搜索 / 使用次数 / 状态；开关关闭返回未启用）
 * - POST   /tags                新建标签（开关开启走分域 createDomainTag，关闭走旧 createTag）
 * - PATCH  /tags/:tagId         改名 / 分类 / 说明 / 置顶 / 启用禁用
 * - POST   /tags/merge          合并标签（同域同库；body {from_id,to_id}；开关关闭返回未启用）
 * - DELETE /tags/:tagId         删除标签（级联解除条目关联；旧行为不变）
 */
@Controller('knowledge')
@UseGuards(SessionGuard)
export class KnowledgeTagsController {
  constructor(
    @Inject(KnowledgeTagsService) private readonly tags: KnowledgeTagsService
  ) {}

  // ── T08 标签搜索（分类分组 + 模糊搜索 + 使用次数 + 状态；声明在 GET tags 之前避免抢注） ──

  @Get('tags/search')
  @HttpCode(HttpStatus.OK)
  async searchTags(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(knowledgeTagSearchQuerySchema)) query: KnowledgeTagSearchQuery
  ) {
    if (!env.KNOWLEDGE_TAG_V2) {
      throw new ServiceUnavailableException({
        code: TAG_V2_DISABLED,
        message: '标签治理未启用'
      });
    }
    // 契约查询与 TagSearchInput 字段一一对齐（exactOptionalPropertyTypes：仅在显式提供时透传）
    const input: TagSearchInput = {};
    if (query.q !== undefined) input.q = query.q;
    if (query.scope !== undefined) input.scope = query.scope;
    if (query.work_id !== undefined) input.work_id = query.work_id;
    if (query.category !== undefined) input.category = query.category;
    if (query.status !== undefined) input.status = query.status;
    if (query.page !== undefined) input.page = query.page;
    if (query.page_size !== undefined) input.page_size = query.page_size;
    return ok(request, await this.tags.searchTags(request.author.id, input));
  }

  // ── 4.2 标签列表（含条目数；T04 保持旧响应结构不变） ──

  @Get('tags')
  @HttpCode(HttpStatus.OK)
  async listTags(
    @Req() request: AuthenticatedRequest,
    @Query(new ZodValidationPipe(knowledgeTagListQuerySchema)) query: KnowledgeTagListQuery
  ) {
    return ok(request, await this.tags.listTags(request.author.id, query.scope, query.work_id));
  }

  // ── 4.2 新建标签（T04：分域；开关关闭时退回旧语义） ──

  @Post('tags')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async createTag(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(createTagBodySchema)) input: CreateTagBody
  ) {
    if (!env.KNOWLEDGE_TAG_V2) {
      // 开关关闭：按旧语义（global/work）落库，旧调用方行为不变
      const legacyInput: { scope: 'global' | 'work'; work_id?: string; name: string } = {
        scope: input.scope === 'author' ? 'global' : 'work',
        name: input.name
      };
      if (input.work_id !== undefined && input.work_id !== null) legacyInput.work_id = input.work_id;
      return ok(request, await this.tags.createTag(request.author.id, legacyInput));
    }

    // exactOptionalPropertyTypes：仅在显式提供时透传可选字段
    const tagInput: CreateDomainTagInput = { scope: input.scope, name: input.name };
    if (input.work_id !== undefined) tagInput.work_id = input.work_id;
    if (input.category !== undefined) tagInput.category = input.category;
    if (input.description !== undefined) tagInput.description = input.description;
    return ok(request, await this.tags.createDomainTag(request.author.id, tagInput));
  }

  // ── 4.2 更新标签（T04：改名 / 分类 / 说明 / 置顶 / 启用禁用） ──

  @Patch('tags/:tagId')
  @UseGuards(CsrfGuard)
  async updateTag(
    @Req() request: AuthenticatedRequest,
    @Param('tagId') tagId: string,
    @Body(new ZodValidationPipe(updateTagBodySchema)) body: UpdateTagBody
  ) {
    if (!env.KNOWLEDGE_TAG_V2) {
      // 开关关闭：旧端点仅支持重命名
      if (body.name === undefined) {
        throw new BadRequestException({
          code: TAG_V2_DISABLED,
          message: '标签治理未启用，仅支持重命名'
        });
      }
      return ok(request, await this.tags.renameTag(request.author.id, tagId, body.name));
    }

    const patch: UpdateDomainTagInput = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.category !== undefined) patch.category = body.category;
    if (body.description !== undefined) patch.description = body.description;
    if (body.is_pinned !== undefined) patch.is_pinned = body.is_pinned;
    if (body.status !== undefined) patch.status = body.status;
    return ok(request, await this.tags.updateDomainTag(request.author.id, tagId, patch));
  }

  // ── T04 合并标签（同域同库；跨域/跨作品 400、越权 404、状态冲突 409） ──

  @Post('tags/merge')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async mergeTag(
    @Req() request: AuthenticatedRequest,
    @Body(new ZodValidationPipe(mergeTagBodySchema)) body: MergeTagBody
  ) {
    if (!env.KNOWLEDGE_TAG_V2) {
      throw new ServiceUnavailableException({
        code: TAG_V2_DISABLED,
        message: '标签治理未启用'
      });
    }
    return ok(request, await this.tags.mergeTags(request.author.id, body.from_id, body.to_id));
  }

  // ── 4.2 删除标签（级联解除条目关联；旧行为不变） ──

  @Delete('tags/:tagId')
  @UseGuards(CsrfGuard)
  async deleteTag(
    @Req() request: AuthenticatedRequest,
    @Param('tagId') tagId: string
  ) {
    return ok(request, await this.tags.deleteTag(request.author.id, tagId));
  }
}
