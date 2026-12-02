import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UseGuards
} from '@nestjs/common';
import { z } from 'zod';
import {
  createPlotBranchRequestSchema,
  reorderPlotBranchesRequestSchema,
  updatePlotBranchRequestSchema
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { PlotBranchService } from './plot-branch.service';

type CreatePlotBranchRequest = z.infer<typeof createPlotBranchRequestSchema>;
type UpdatePlotBranchRequest = z.infer<typeof updatePlotBranchRequestSchema>;
type ReorderPlotBranchesRequest = z.infer<typeof reorderPlotBranchesRequestSchema>;

/**
 * M3c-4 剧情分支接口（T09）：建/改/排序/删，读取走 GET plot-tree?branch=。
 */
@Controller()
@UseGuards(SessionGuard)
export class PlotBranchController {
  constructor(@Inject(PlotBranchService) private readonly branches: PlotBranchService) {}

  @Post('works/:workId/plot-tree/branches')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CsrfGuard)
  async createBranch(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(createPlotBranchRequestSchema)) input: CreatePlotBranchRequest
  ) {
    return ok(request, await this.branches.createBranch(request.author.id, workId, input));
  }

  @Patch('works/:workId/plot-tree/branches/:branchId')
  @UseGuards(CsrfGuard)
  async updateBranch(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('branchId') branchId: string,
    @Body(new ZodValidationPipe(updatePlotBranchRequestSchema)) input: UpdatePlotBranchRequest
  ) {
    return ok(request, await this.branches.updateBranch(request.author.id, workId, branchId, input));
  }

  @Put('works/:workId/plot-tree/branches/order')
  @UseGuards(CsrfGuard)
  async reorderBranches(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(reorderPlotBranchesRequestSchema)) input: ReorderPlotBranchesRequest
  ) {
    return ok(request, await this.branches.reorderBranches(request.author.id, workId, input));
  }

  @Delete('works/:workId/plot-tree/branches/:branchId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async deleteBranch(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('branchId') branchId: string
  ) {
    return ok(request, await this.branches.deleteBranch(request.author.id, workId, branchId));
  }
}
