// M3c-6 T06 读者信息差地图 —— 信息差体检（F-01–F-05，设计 §6.2）。
// 纯函数，只读计算。对每条事实做以下检查：
//   F-01 角色使用未知事实（error）：use 时刻重放状态为 unaware / false_belief
//   F-02 读者早于计划揭示获知（warning）：reader_learn 章序 < 计划揭示章序
//   F-03 事实从未向读者揭示（info）：active 且无 reader_learn
//   F-04 角色误信未纠正（info）：最终状态 false_belief 且无后续 learn
//   F-05 戏剧反讽（info）：读者已知、角色未知；缺章序事件一律上报（不参与 F-01/F-02 跨章判断）
// 缺章序事件（order 无记录）不参与 F-01 / F-02 跨章判断，只报 F-05（§6.2 末段）。
// 结果与契约 plotFactCheckupIssueSchema 对齐（T05 契约），由服务层组装。

import type { PlotFactCheckupIssue, PlotFactCheckupSummary } from '@storyforge/contracts';
import { buildFactEventOrder, deriveKnowledgeState, type ReplayEvent } from './plot-facts-replay';

/** 体检输入的一条事实（服务层从 plot_facts 表查出） */
export interface FactCheckupFact {
  id: string;
  status: 'active' | 'archived';
  planned_reveal_chapter_id: string | null;
}

/** 体检输入：事实列表 + 各事实事件队列（未排序，函数内排序）；章序由调用方提供 */
export interface FactCheckupInput {
  facts: FactCheckupFact[];
  eventsByFact: Map<string, ReplayEvent[]>;
  chapterOrder?: Map<string, number>;
}

const ORDER_UNKNOWN = Number.POSITIVE_INFINITY;

/**
 * 对单条事实做 F-01–F-05 检查，返回问题列表（按 code 顺序，F-01 在前）。
 * events 须为原始（未排序），本函数内部按 buildFactEventOrder 排序。
 */
function checkFact(
  fact: FactCheckupFact,
  events: ReplayEvent[],
  order: Map<string, number>
): PlotFactCheckupIssue[] {
  const issues: PlotFactCheckupIssue[] = [];
  const sorted = buildFactEventOrder(events, order);

  // F-01：角色使用未知事实。按「use 事件」逐个检查，用「截至该 use 的已排序前缀」求状态。
  // 排序已保证同章知识事件在 use 之前，因此前缀重放不会误判同章「先获知后使用」。
  for (let i = 0; i < sorted.length; i++) {
    const event = sorted[i]!;
    if (event.event_type !== 'character_use') continue;
    const chapterKnown = order.has(event.chapter_id);
    if (!chapterKnown) continue; // 缺章序 → 只上报 F-05
    const prefix = sorted.slice(0, i + 1);
    const state = deriveKnowledgeState(prefix, event.character_id ?? '');
    if (state === 'unaware' || state === 'false_belief') {
      issues.push({
        code: 'F-01',
        severity: 'error',
        fact_id: fact.id,
        chapter_id: event.chapter_id,
        character_id: event.character_id,
        knowledge_state: state,
        message:
          state === 'false_belief'
            ? `角色在误信状态下使用了事实 ${fact.id}`
            : `角色在使用事实 ${fact.id} 时尚不知情`
      });
    }
  }

  // F-02：读者早于计划揭示获知。取最早 reader_learn 章序，与计划揭示章序比较。
  if (fact.planned_reveal_chapter_id) {
    const revealOrder = order.get(fact.planned_reveal_chapter_id) ?? ORDER_UNKNOWN;
    let earliestReader: number | null = null;
    for (const event of sorted) {
      if (event.event_type !== 'reader_learn') continue;
      const o = order.get(event.chapter_id);
      if (o === undefined) continue; // 缺章序 reader_learn 不参与跨章判断
      if (earliestReader === null || o < earliestReader) earliestReader = o;
    }
    if (earliestReader !== null && revealOrder !== ORDER_UNKNOWN && earliestReader < revealOrder) {
      issues.push({
        code: 'F-02',
        severity: 'warning',
        fact_id: fact.id,
        chapter_id: fact.planned_reveal_chapter_id,
        character_id: null,
        knowledge_state: null,
        message: `读者在第 ${earliestReader + 1} 章获知事实，早于计划揭示章`
      });
    }
  }

  // F-03：事实从未向读者揭示（active 且无 reader_learn）。
  if (fact.status === 'active' && !sorted.some((e) => e.event_type === 'reader_learn')) {
    issues.push({
      code: 'F-03',
      severity: 'info',
      fact_id: fact.id,
      chapter_id: null,
      character_id: null,
      knowledge_state: null,
      message: `事实 ${fact.id} 尚未向读者揭示`
    });
  }

  // F-04：角色误信未纠正。对每个出现过 false_belief 的角色，检查最终状态。
  const charactersWithFalseBelief = new Set(
    sorted
      .filter((e) => e.event_type === 'character_false_belief' && e.character_id)
      .map((e) => e.character_id as string)
  );
  for (const characterId of charactersWithFalseBelief) {
    const state = deriveKnowledgeState(sorted, characterId);
    if (state === 'false_belief') {
      issues.push({
        code: 'F-04',
        severity: 'info',
        fact_id: fact.id,
        chapter_id: null,
        character_id: characterId,
        knowledge_state: null,
        message: `角色 ${characterId} 对事实 ${fact.id} 的误信尚未纠正`
      });
    }
  }

  // F-05：缺章序事件一律上报（不参与 F-01 / F-02 跨章判断，§6.2 末段）；
  // 以及戏剧反讽 —— 读者已知、角色未知的使用事件。
  const readerKnows = sorted.some((e) => e.event_type === 'reader_learn');
  const knownCharacters = new Set(
    sorted
      .filter(
        (e) =>
          e.character_id &&
          (e.event_type === 'character_learn' || e.event_type === 'character_false_belief')
      )
      .map((e) => e.character_id as string)
  );
  for (const event of sorted) {
    if (event.event_type !== 'character_use') continue;
    if (!event.character_id) continue;
    if (!order.has(event.chapter_id)) {
      // 缺章序使用事件：无法判断先后，只上报（与 reader 状态无关）
      issues.push({
        code: 'F-05',
        severity: 'info',
        fact_id: fact.id,
        chapter_id: event.chapter_id,
        character_id: event.character_id,
        knowledge_state: null,
        message: `事件位于未知章节，无法判定角色 ${event.character_id} 的知情状态`
      });
      continue;
    }
    if (readerKnows && !knownCharacters.has(event.character_id)) {
      // 角色从未获知（或只遗忘），读者已知 → 戏剧反讽
      issues.push({
        code: 'F-05',
        severity: 'info',
        fact_id: fact.id,
        chapter_id: event.chapter_id,
        character_id: event.character_id,
        knowledge_state: null,
        message: `读者已知事实 ${fact.id}，角色 ${event.character_id} 尚不知情（戏剧反讽）`
      });
    }
  }

  return issues;
}

/**
 * 运行全部事实的体检，返回问题列表（按事实顺序、问题内 code 顺序）。
 * chapterOrder 缺省时视为空（全部事件缺章序，只上报 F-05，不判 F-01/F-02）。
 */
export function runFactCheckup(input: FactCheckupInput): PlotFactCheckupIssue[] {
  const order = input.chapterOrder ?? new Map<string, number>();
  const issues: PlotFactCheckupIssue[] = [];
  for (const fact of input.facts) {
    const events = input.eventsByFact.get(fact.id) ?? [];
    issues.push(...checkFact(fact, events, order));
  }
  return issues;
}

/** 按严重度汇总问题数（与契约 plotFactCheckupSummarySchema 对齐） */
export function buildFactCheckupSummary(issues: PlotFactCheckupIssue[]): PlotFactCheckupSummary {
  let errors = 0;
  let warnings = 0;
  let infos = 0;
  for (const issue of issues) {
    if (issue.severity === 'error') errors++;
    else if (issue.severity === 'warning') warnings++;
    else infos++;
  }
  return { total: issues.length, errors, warnings, infos };
}
