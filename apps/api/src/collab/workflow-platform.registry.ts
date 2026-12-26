import { BadRequestException, Injectable } from '@nestjs/common';
import type { WorkflowPlatform } from '@storyforge/contracts';
import type { WorkflowPlatformAdapter } from './workflow-platform.types';

// 06 域批次 4（T4.2）· 工作流平台注册表
// 未知平台一律 400 WORKFLOW_PLATFORM_UNSUPPORTED（出口判据 3），不静默回落 Coze。
// 任务处理器（WorkflowRunHandler）只依赖本注册表，不感知具体平台实现。
@Injectable()
export class WorkflowPlatformRegistry {
  private readonly adapters = new Map<WorkflowPlatform, WorkflowPlatformAdapter>();

  register(adapter: WorkflowPlatformAdapter): void {
    if (this.adapters.has(adapter.platform)) {
      throw new Error(`Workflow platform already registered: ${adapter.platform}`);
    }
    this.adapters.set(adapter.platform, adapter);
  }

  get(platform: string): WorkflowPlatformAdapter {
    const adapter = this.adapters.get(platform as WorkflowPlatform);
    if (!adapter) {
      throw new BadRequestException({
        code: 'WORKFLOW_PLATFORM_UNSUPPORTED',
        message: `不支持的工作流平台：${platform}`
      });
    }
    return adapter;
  }

  has(platform: string): boolean {
    return this.adapters.has(platform as WorkflowPlatform);
  }

  names(): WorkflowPlatform[] {
    return [...this.adapters.keys()];
  }
}
