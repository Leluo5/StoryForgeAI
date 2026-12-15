// M3c-6 T15 角色弧光体检 —— A-01–A-05（角色弧光绑定设计 §6.3）。
// 纯函数，只读计算；成长事件是唯一事实来源，弧光只提供阶段维度。
//   A-01 阶段断档（warning）：active 弧光某阶段没有 active 成长事件
//   A-02 阶段倒置（error）：按章节顺序，后发生事件绑定的阶段位置小于前一事件
//   A-03 阶段跳跃（warning）：相邻事件阶段位置跨度大于 1
//   A-04 未完成（info）：最后一个阶段没有事件，且前面阶段已有事件（避免与 A-01 重复）
//   A-05 未落点（info）：绑定阶段的事件缺少 chapter_id 或 plot_node_id
// 顺序口径：章节顺序优先（卷 position → 章 position），缺章序或同章事件不参与 A-02/A-03。

import type { CharacterArcIssue, CharacterArcCheckupSummary } from '@storyforge/contracts';

export interface ArcCheckupStage {
  id: string;
  name: string;
  position: number;
}

export interface ArcCheckupEvent {
  id: string;
  title: string;
  arc_stage_id: string;
  chapter_id: string | null;
  plot_node_id: string | null;
}

export interface ArcCheckupInput {
  arc_id: string;
  character_id: string;
  stages: ArcCheckupStage[];
  /** 已按 status='active' 过滤的绑定事件 */
  events: ArcCheckupEvent[];
  /** chapterId → 章序；缺少映射的章节视为 unknown，不参与顺序判断 */
  chapterOrder: Map<string, number>;
}

function issue(
  input: ArcCheckupInput,
  code: CharacterArcIssue['code'],
  severity: CharacterArcIssue['severity'],
  message: string,
  stageId: string | null,
  eventId: string | null
): CharacterArcIssue {
  return {
    code,
    severity,
    character_id: input.character_id,
    arc_id: input.arc_id,
    stage_id: stageId,
    event_id: eventId,
    message
  };
}

/** 单条弧光的 A-01–A-05 */
export function runArcCheckup(input: ArcCheckupInput): CharacterArcIssue[] {
  const issues: CharacterArcIssue[] = [];
  const stageById = new Map(input.stages.map((stage) => [stage.id, stage]));
  const sortedStages = [...input.stages].sort((a, b) => a.position - b.position);
  const lastStage = sortedStages[sortedStages.length - 1] ?? null;
  const eventsByStage = new Map<string, ArcCheckupEvent[]>();
  for (const event of input.events) {
    const list = eventsByStage.get(event.arc_stage_id) ?? [];
    list.push(event);
    eventsByStage.set(event.arc_stage_id, list);
  }
  // A-01 阶段断档：最后一阶段在「前面已有事件」时交给 A-04，避免重复提示
  for (const stage of sortedStages) {
    if (lastStage && stage.id === lastStage.id) continue;
    if ((eventsByStage.get(stage.id) ?? []).length > 0) continue;
    issues.push(
      issue(input, 'A-01', 'warning', `阶段断档：${stage.name} 没有绑定成长事件`, stage.id, null)
    );
  }

  // A-02 / A-03：仅比较有明确章序且不同章的事件
  const ordered = input.events
    .filter((event) => event.chapter_id !== null && input.chapterOrder.has(event.chapter_id))
    .map((event) => ({ event, order: input.chapterOrder.get(event.chapter_id!)! }))
    .sort((a, b) => a.order - b.order);
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1]!;
    const current = ordered[index]!;
    // 同章事件无序，不参与判断
    if (current.order === previous.order) continue;
    const previousStage = stageById.get(previous.event.arc_stage_id);
    const currentStage = stageById.get(current.event.arc_stage_id);
    if (!previousStage || !currentStage) continue;
    if (currentStage.position < previousStage.position) {
      issues.push(
        issue(
          input,
          'A-02',
          'error',
          `阶段倒置：${current.event.title} 绑定「${currentStage.name}」，晚于「${previousStage.name}」阶段的事件`,
          currentStage.id,
          current.event.id
        )
      );
    } else if (currentStage.position - previousStage.position > 1) {
      issues.push(
        issue(
          input,
          'A-03',
          'warning',
          `阶段跳跃：从「${previousStage.name}」跳到「${currentStage.name}」，中间阶段没有推进事件`,
          currentStage.id,
          current.event.id
        )
      );
    }
  }

  // A-04 未完成：最后阶段没有事件，但前面已有事件；一条事件都没有时退回 A-01
  if (lastStage && (eventsByStage.get(lastStage.id) ?? []).length === 0) {
    const earlierHasEvent = sortedStages
      .filter((stage) => stage.id !== lastStage.id)
      .some((stage) => (eventsByStage.get(stage.id) ?? []).length > 0);
    if (earlierHasEvent) {
      issues.push(
        issue(input, 'A-04', 'info', `未完成：终局阶段「${lastStage.name}」还没有推进事件`, lastStage.id, null)
      );
    } else {
      issues.push(
        issue(input, 'A-01', 'warning', `阶段断档：${lastStage.name} 没有绑定成长事件`, lastStage.id, null)
      );
    }
  }

  // A-05 未落点：缺章节或剧情节点
  for (const event of input.events) {
    if (event.chapter_id !== null && event.plot_node_id !== null) continue;
    const missing = event.chapter_id === null ? '章节' : '剧情节点';
    issues.push(
      issue(input, 'A-05', 'info', `未落点：${event.title} 缺少${missing}关联`, event.arc_stage_id, event.id)
    );
  }

  return issues;
}

export function summarizeArcIssues(issues: CharacterArcIssue[]): CharacterArcCheckupSummary {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const item of issues) {
    if (item.severity === 'error') errors += 1;
    else if (item.severity === 'warning') warnings += 1;
    else infos += 1;
  }
  return { total: issues.length, errors, warnings, infos };
}
