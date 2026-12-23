import { describe, expect, it } from 'vitest';
import {
  plotNodeAttributesSchema,
  plotPositionSchema,
  plotNodeSchema,
  plotTreeResponseSchema,
  plotTreeQuerySchema,
  setPlotNodeOwnersRequestSchema,
  plotNodeOwnersResponseSchema,
  importPlotTreeRequestSchema,
  createPlotLinkRequestSchema,
  createDerivationSessionRequestSchema,
  derivationStepSchema,
  createDerivationCandidateRequestSchema,
  createPlotGenerationRequestSchema,
  commitPlotGenerationRequestSchema,
  syncRoomSchema,
  syncRoomActionSchema,
  plotBranchSchema,
  plotVersionSchema,
  plotTextAnchorSchema,
  plotVersionDiffSchema,
  createPlotBranchRequestSchema,
  updatePlotBranchRequestSchema,
  rollbackPlotVersionRequestSchema,
  createPlotTextAnchorRequestSchema,
  plotBranchScopeSchema,
  plotLinkCausalTypeSchema,
  plotLinkSchema,
  plotNodeCausalRoleSchema,
  updatePlotLinkRequestSchema,
  plotCausalIssueSchema,
  plotCausalCheckupResponseSchema,
  plotCausalCheckupQuerySchema,
  exportPlotTreeSchema,
  IMPORT_SCHEMA_VERSION,
  createPlotForksRequestSchema,
  adoptPlotForkRequestSchema,
  plotDeriveForkSchema,
  plotForkCompareResponseSchema,
  adoptPlotForkResponseSchema,
  createPlotGenerationDiffRequestSchema,
  plotGenerationDiffSchema,
  mergePlotGenerationDiffRequestSchema,
  mergePlotGenerationDiffResponseSchema,
  plotNodeStatusSchema,
  plotHealthIssueSchema,
  plotWorkHealthResponseSchema,
  plotHealthQuerySchema,
  updatePlotNodeStatusRequestSchema,
  updatePlotNodeStatusResponseSchema,
  createPlotNodeDraftRequestSchema,
  plotNodeDraftContextSchema,
  plotNodeDraftSchema,
  acceptPlotNodeDraftRequestSchema,
  plotNodeDraftAcceptResponseSchema,
  PLOT_NODE_DRAFT_DEFAULT_TOOL,
  plotGenerationListQuerySchema,
  plotGenerationListResponseSchema,
  plotGenerationDraftSummarySchema
} from './plot';

const uuid = () => crypto.randomUUID();
const now = new Date().toISOString();

function node(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    tree_id: uuid(),
    parent_id: null,
    sibling_order: 0,
    title: '初遇',
    summary: null,
    content: '',
    attributes: {},
    position: { x: 0, y: 0 },
    group_id: null,
    origin: 'manual',
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

describe('plot contracts', () => {
  it('enforces strict node attributes and position bounds', () => {
    expect(plotNodeAttributesSchema.safeParse({ time_point: '第三夜', place: '旅馆' }).success).toBe(true);
    expect(plotNodeAttributesSchema.safeParse({ unknown: 'x' }).success).toBe(false);
    expect(plotPositionSchema.safeParse({ x: 1_000_001, y: 0 }).success).toBe(false);
    expect(plotPositionSchema.safeParse({ x: 10.5, y: 0 }).success).toBe(false);
  });

  it('accepts an empty tree response and rejects a non-nullable tree payload', () => {
    const empty = plotTreeResponseSchema.parse({ tree: null, nodes: [], links: [], groups: [] });
    expect(empty.tree).toBeNull();
    expect(plotTreeResponseSchema.safeParse({ tree: { title: 'x' }, nodes: [], links: [], groups: [] }).success).toBe(
      false
    );
  });

  it('rejects duplicate link source and target, and unknown link type', () => {
    const id = uuid();
    expect(
      createPlotLinkRequestSchema.safeParse({
        source_id: id,
        target_id: id,
        type: 'linear'
      }).success
    ).toBe(false);
    expect(
      createPlotLinkRequestSchema.safeParse({
        source_id: uuid(),
        target_id: uuid(),
        type: 'bogus'
      }).success
    ).toBe(false);
  });

  it('accepts schema_version 1 and 2 on import and validates node count cap', () => {
    const payload = {
      schema_version: 1,
      exported_at: now,
      tree: { title: '主线' },
      nodes: [node()],
      links: [],
      groups: []
    };
    expect(importPlotTreeRequestSchema.safeParse(payload).success).toBe(true);
    const v2 = {
      ...payload,
      schema_version: 2,
      nodes: [{ ...node(), branch_id: uuid() }],
      branches: [{ id: uuid(), parent_branch_id: null, parent_node_id: uuid(), name: '支线', sort_order: 0 }]
    };
    expect(importPlotTreeRequestSchema.safeParse(v2).success).toBe(true);
    // M3c-6 T10：v3（含因果字段）也接受；v4 未定义
    expect(importPlotTreeRequestSchema.safeParse({ ...payload, schema_version: 3 }).success).toBe(true);
    expect(importPlotTreeRequestSchema.safeParse({ ...payload, schema_version: 4 }).success).toBe(false);
    expect(
      importPlotTreeRequestSchema.safeParse({
        ...payload,
        nodes: Array.from({ length: 2001 }, () => node())
      }).success
    ).toBe(false);
  });

  it('requires at least one character source and at most 20 in a derivation session', () => {
    const base = {
      start_node_id: uuid(),
      place: '雾都旅馆',
      background: '侦探调查失踪案'
    };
    expect(createDerivationSessionRequestSchema.safeParse({ ...base, characters: [] }).success).toBe(false);
    // 仅角色版图引用也合法：角色自动带入后无需再手录文本
    expect(
      createDerivationSessionRequestSchema.safeParse({
        ...base,
        characters: [],
        character_refs: [{ character_id: uuid(), name: '林远', source: 'roster' }]
      }).success
    ).toBe(true);
    expect(
      createDerivationSessionRequestSchema.safeParse({
        ...base,
        characters: [{ name: '林远', description: '侦探' }]
      }).success
    ).toBe(true);
    expect(
      createDerivationSessionRequestSchema.safeParse({
        ...base,
        characters: Array.from({ length: 21 }, () => ({ name: '角色', description: '' }))
      }).success
    ).toBe(false);
  });

  it('validates derivation step branches (2~4) and character payload', () => {
    const step = {
      id: uuid(),
      session_id: uuid(),
      step_no: 1,
      content: '停电了',
      event: null,
      new_characters: [],
      branches: [
        { id: 'a', label: '追问', description: '继续追问' },
        { id: 'b', label: '离开', description: '按兵不动' }
      ],
      chosen_branch_id: null,
      task_id: null,
      created_at: now,
      updated_at: now
    };
    expect(derivationStepSchema.safeParse(step).success).toBe(true);
    expect(derivationStepSchema.safeParse({ ...step, branches: [step.branches[0]] }).success).toBe(false);
  });

  it('caps candidate payload at 50 nodes', () => {
    const candidates = Array.from({ length: 51 }, () => ({ title: '节点', summary: null, content: '', parent_index: null }));
    expect(createDerivationCandidateRequestSchema.safeParse({ split_by_step: false, placement: 'child' }).success).toBe(
      true
    );
    expect(
      createDerivationCandidateRequestSchema.safeParse({
        split_by_step: false,
        placement: 'child',
        payload: { nodes: candidates }
      }).success
    ).toBe(false);
  });

  it('requires text for outline generation and chapter for novel_text generation', () => {
    expect(createPlotGenerationRequestSchema.safeParse({ source: 'outline', text: '短' }).success).toBe(false);
    expect(
      createPlotGenerationRequestSchema.safeParse({ source: 'outline', text: '第一幕：初遇，雨夜的旅馆大厅。' }).success
    ).toBe(true);
    expect(createPlotGenerationRequestSchema.safeParse({ source: 'novel_text' }).success).toBe(false);
    expect(
      createPlotGenerationRequestSchema.safeParse({ source: 'novel_text', chapter_id: uuid() }).success
    ).toBe(true);
  });

  it('requires explicit overwrite confirmation when committing a generation draft', () => {
    expect(commitPlotGenerationRequestSchema.safeParse({ mode: 'replace' }).success).toBe(false);
    expect(commitPlotGenerationRequestSchema.safeParse({ mode: 'replace', confirm_overwrite: true }).success).toBe(true);
    expect(commitPlotGenerationRequestSchema.safeParse({ mode: 'append' }).success).toBe(true);
  });

  it('keeps node schema strict on origin and required title', () => {
    expect(plotNodeSchema.safeParse(node()).success).toBe(true);
    expect(plotNodeSchema.safeParse(node({ origin: 'bogus' })).success).toBe(false);
    expect(plotNodeSchema.safeParse(node({ title: '' })).success).toBe(false);
  });

  it('validates node owner requests without duplicate characters', () => {
    const characterId = uuid();
    expect(setPlotNodeOwnersRequestSchema.safeParse({ owners: [] }).success).toBe(true);
    expect(
      setPlotNodeOwnersRequestSchema.safeParse({
        owners: [{ character_id: characterId, is_exclusive: true }]
      }).success
    ).toBe(true);
    expect(
      setPlotNodeOwnersRequestSchema.safeParse({
        owners: [
          { character_id: characterId, is_exclusive: true },
          { character_id: characterId, is_exclusive: false }
        ]
      }).success
    ).toBe(false);
    expect(
      setPlotNodeOwnersRequestSchema.safeParse({
        owners: Array.from({ length: 11 }, () => ({ character_id: uuid(), is_exclusive: false }))
      }).success
    ).toBe(false);
  });

  it('parses old tree responses and responses carrying owners', () => {
    expect(plotTreeResponseSchema.safeParse({ tree: null, nodes: [], links: [], groups: [] }).success).toBe(true);
    const characterId = uuid();
    const nodeId = uuid();
    const response = {
      tree: null,
      nodes: [],
      links: [],
      groups: [],
      owners: [{ node_id: nodeId, character_id: characterId, is_exclusive: true }],
      archived_owner_nodes: [{ node_id: nodeId, character_ids: [characterId], position: { x: 1, y: 2 } }]
    };
    expect(plotTreeResponseSchema.safeParse(response).success).toBe(true);
    expect(
      plotNodeOwnersResponseSchema.safeParse({
        node_id: nodeId,
        owners: [{ node_id: nodeId, character_id: characterId, is_exclusive: false }]
      }).success
    ).toBe(true);
  });

  it('defaults includeArchivedOwner to false and coerces query strings', () => {
    expect(plotTreeQuerySchema.parse({})).toEqual({ includeArchivedOwner: false, branch: 'main' });
    expect(plotTreeQuerySchema.parse({ includeArchivedOwner: 'true' })).toEqual({
      includeArchivedOwner: true,
      branch: 'main'
    });
    expect(
      plotTreeQuerySchema.parse({ branch: '11111111-1111-4111-8111-111111111111' })
    ).toEqual({ includeArchivedOwner: false, branch: '11111111-1111-4111-8111-111111111111' });
  });

  it('validates sync-room action enum and accepts push/pull payloads', () => {
    expect(syncRoomActionSchema.safeParse('push').success).toBe(true);
    expect(syncRoomActionSchema.safeParse('pull').success).toBe(true);
    expect(syncRoomActionSchema.safeParse('explode').success).toBe(false);
    expect(syncRoomSchema.safeParse({ action: 'push', context_node_ids: [uuid()] }).success).toBe(true);
    expect(syncRoomSchema.safeParse({ action: 'pull' }).success).toBe(true);
    // 契约层只做格式校验，语义合法性由 service 层判定（非法值抛 400）
    expect(syncRoomSchema.safeParse({ action: 'explode' }).success).toBe(true);
  });

  it('accepts sync_room_origin inside strict node attributes', () => {
    expect(plotNodeAttributesSchema.safeParse({ sync_room_origin: `sync-room:${uuid()}:1` }).success).toBe(true);
    expect(plotNodeAttributesSchema.safeParse({ sync_room_origin: 'x'.repeat(201) }).success).toBe(false);
  });

  // ── M3c-4 剧情增强契约 ──

  it('enforces branch name bounds (1~80) and mount node requirement', () => {
    const base = { parent_node_id: uuid(), name: '支线A' };
    expect(createPlotBranchRequestSchema.safeParse(base).success).toBe(true);
    expect(createPlotBranchRequestSchema.safeParse({ ...base, name: '' }).success).toBe(false);
    expect(createPlotBranchRequestSchema.safeParse({ ...base, name: 'x'.repeat(81) }).success).toBe(false);
    // parent_node_id 必填
    expect(createPlotBranchRequestSchema.safeParse({ name: '支线A' }).success).toBe(false);
    expect(createPlotBranchRequestSchema.safeParse({ ...base, sort_order: -1 }).success).toBe(false);
  });

  it('keeps branch name repeatable (no uniqueness) and validates update payload', () => {
    const branch = {
      id: uuid(),
      tree_id: uuid(),
      parent_branch_id: null,
      parent_node_id: uuid(),
      name: '支线A',
      sort_order: 0,
      created_at: now,
      updated_at: now
    };
    expect(plotBranchSchema.safeParse(branch).success).toBe(true);
    expect(plotBranchSchema.safeParse({ ...branch, parent_branch_id: uuid() }).success).toBe(true);
    expect(plotBranchSchema.safeParse({ ...branch, sort_order: -1 }).success).toBe(false);
    expect(updatePlotBranchRequestSchema.safeParse({ name: '改名' }).success).toBe(true);
    expect(updatePlotBranchRequestSchema.safeParse({ sort_order: 1 }).success).toBe(true);
    expect(updatePlotBranchRequestSchema.safeParse({ name: '' }).success).toBe(false);
  });

  it('extends plotNode with optional branch_id and tree response with branch defaults', () => {
    const n = node();
    expect(plotNodeSchema.safeParse(n).success).toBe(true);
    expect(plotNodeSchema.safeParse(node({ branch_id: uuid() })).success).toBe(true);
    // 旧响应缺 branch_id 仍通过（向后兼容）
    expect(plotNodeSchema.safeParse(n).success).toBe(true);
    // 树响应旧字段缺省时分支字段可缺（类型层面可选，运行时由服务层填充默认）
    const parsed = plotTreeResponseSchema.parse({ tree: null, nodes: [], links: [], groups: [] });
    expect(parsed.branches ?? []).toEqual([]);
    expect(parsed.branch_scope ?? 'main').toBe('main');
    expect(parsed.mount_node ?? null).toBeNull();
  });

  it('parses branch_scope as main or uuid and rejects others', () => {
    expect(plotBranchScopeSchema.safeParse('main').success).toBe(true);
    expect(plotBranchScopeSchema.safeParse(uuid()).success).toBe(true);
    expect(plotBranchScopeSchema.safeParse('branch-1').success).toBe(false);
  });

  it('validates version schema without snapshot and requires confirm on rollback', () => {
    const version = {
      id: uuid(),
      tree_id: uuid(),
      version_no: 1,
      parent_version_no: null,
      restored_from_version_no: null,
      change_type: 'manual',
      note: '',
      diff_summary: {},
      created_by: uuid(),
      created_at: now
    };
    expect(plotVersionSchema.safeParse(version).success).toBe(true);
    // snapshot 不属于响应字段：宽松 schema 会剥离多余键（与既有 schema 风格一致，不报错）
    expect(plotVersionSchema.parse({ ...version, snapshot: {} }).snapshot).toBeUndefined();
    expect(plotVersionSchema.safeParse({ ...version, change_type: 'rollback', restored_from_version_no: 1 }).success).toBe(true);
    expect(plotVersionSchema.safeParse({ ...version, change_type: 'bogus' }).success).toBe(false);
    // 回滚 confirm 必填 true
    expect(rollbackPlotVersionRequestSchema.safeParse({ confirm: false }).success).toBe(false);
    expect(rollbackPlotVersionRequestSchema.safeParse({ confirm: true }).success).toBe(true);
    expect(rollbackPlotVersionRequestSchema.safeParse({}).success).toBe(false);
  });

  it('rejects over-long anchor excerpt and validates anchor status', () => {
    expect(createPlotTextAnchorRequestSchema.safeParse({ chapter_id: uuid(), paragraph_pid: uuid(), excerpt: '段首' }).success).toBe(true);
    expect(createPlotTextAnchorRequestSchema.safeParse({ chapter_id: uuid(), paragraph_pid: uuid(), excerpt: 'x'.repeat(121) }).success).toBe(false);
    const anchor = {
      id: uuid(),
      node_id: uuid(),
      chapter_id: uuid(),
      paragraph_pid: uuid(),
      excerpt: '段首摘要',
      status: 'active',
      invalid_reason: null,
      created_at: now
    };
    expect(plotTextAnchorSchema.safeParse(anchor).success).toBe(true);
    expect(plotTextAnchorSchema.safeParse({ ...anchor, status: 'invalid', invalid_reason: 'paragraph_missing' }).success).toBe(true);
    expect(plotTextAnchorSchema.safeParse({ ...anchor, status: 'gone' }).success).toBe(false);
    // W17 T08：旧响应缺 source 时按 manual 解析，draft 来源可读
    expect(plotTextAnchorSchema.parse(anchor).source).toBe('manual');
    expect(plotTextAnchorSchema.safeParse({ ...anchor, source: 'draft' }).success).toBe(true);
    expect(plotTextAnchorSchema.safeParse({ ...anchor, source: 'bogus' }).success).toBe(false);
  });

  it('validates node draft request defaults and anchor write-back response', () => {
    const chapterId = uuid();
    const nodeId = uuid();
    const parsed = createPlotNodeDraftRequestSchema.parse({ chapter_id: chapterId });
    expect(parsed.tool).toBe(PLOT_NODE_DRAFT_DEFAULT_TOOL);
    expect(createPlotNodeDraftRequestSchema.safeParse({ chapter_id: chapterId, tool: '' }).success).toBe(false);
    expect(createPlotNodeDraftRequestSchema.safeParse({ chapter_id: chapterId, extra: 1 }).success).toBe(false);
    expect(acceptPlotNodeDraftRequestSchema.safeParse({}).success).toBe(true);
    expect(acceptPlotNodeDraftRequestSchema.safeParse({ paragraph_pid: uuid() }).success).toBe(true);

    const draft = {
      task_id: uuid(),
      node_id: nodeId,
      chapter_id: chapterId,
      base_version: 3,
      revision_set_id: null,
      created: true,
      context: {
        version: 1,
        node_id: nodeId,
        node_title: '初遇',
        node_summary: null,
        preceding_node_ids: [],
        character_ids: []
      }
    };
    expect(plotNodeDraftSchema.safeParse(draft).success).toBe(true);
    expect(plotNodeDraftSchema.safeParse({ ...draft, base_version: -1 }).success).toBe(false);

    const anchor = {
      id: uuid(),
      node_id: nodeId,
      chapter_id: chapterId,
      paragraph_pid: uuid(),
      excerpt: '段首摘要',
      status: 'active',
      invalid_reason: null,
      source: 'draft',
      created_at: now
    };
    const accepted = {
      task_id: uuid(),
      node_id: nodeId,
      revision_set_id: uuid(),
      chapter_version: 4,
      accepted_operations: 1,
      anchor,
      anchor_created: true,
      anchor_skipped_reason: null
    };
    expect(plotNodeDraftAcceptResponseSchema.safeParse(accepted).success).toBe(true);
    expect(plotNodeDraftAcceptResponseSchema.safeParse({ ...accepted, anchor: null, anchor_created: false, anchor_skipped_reason: 'no_paragraph' }).success).toBe(true);
    expect(plotNodeDraftAcceptResponseSchema.safeParse({ ...accepted, anchor_skipped_reason: 'bogus' }).success).toBe(false);
  });

  it('accepts optional node draft snapshot fields and stays backward compatible', () => {
    const nodeId = uuid();
    const precedingId = uuid();
    const characterId = uuid();
    const legacy = {
      version: 1,
      node_id: nodeId,
      node_title: '初遇',
      node_summary: '主角在旅馆初遇线人',
      preceding_node_ids: [precedingId],
      character_ids: [characterId]
    };
    // 旧上下文（无快照增量字段）仍可解析
    expect(plotNodeDraftContextSchema.safeParse(legacy).success).toBe(true);

    const withSnapshot = {
      ...legacy,
      node_content: '节点正文',
      preceding: [{ node_id: precedingId, title: '开端', summary: '主角登场' }],
      characters: [{ character_id: characterId, name: '林远', one_line: '侦探' }]
    };
    const parsed = plotNodeDraftContextSchema.parse(withSnapshot);
    expect(parsed.preceding).toHaveLength(1);
    expect(parsed.characters?.[0]?.name).toBe('林远');
    // 快照字段内部形状严格校验
    expect(
      plotNodeDraftContextSchema.safeParse({
        ...withSnapshot,
        preceding: [{ node_id: precedingId, title: '开端', summary: '主角登场', extra: 1 }]
      }).success
    ).toBe(false);
    expect(
      plotNodeDraftContextSchema.safeParse({
        ...withSnapshot,
        characters: [{ character_id: characterId, name: '林远' }]
      }).success
    ).toBe(false);
  });

  it('dedupes character_refs and enforces the 6-ref cap with combined limit', () => {
    const base = {
      start_node_id: uuid(),
      place: '雾都旅馆',
      background: '侦探调查失踪案'
    };
    const cid = uuid();
    const ref = (id: string) => ({ character_id: id, name: '林远', source: 'roster' });
    expect(
      createDerivationSessionRequestSchema.safeParse({ ...base, characters: [{ name: '林远', description: '' }], character_refs: [ref(cid)] }).success
    ).toBe(true);
    // 重复角色引用失败
    expect(
      createDerivationSessionRequestSchema.safeParse({ ...base, characters: [{ name: '林远', description: '' }], character_refs: [ref(cid), ref(cid)] }).success
    ).toBe(false);
    // 超过 6 个引用失败
    expect(
      createDerivationSessionRequestSchema.safeParse({
        ...base,
        characters: [{ name: '林远', description: '' }],
        character_refs: Array.from({ length: 7 }, () => ref(uuid()))
      }).success
    ).toBe(false);
    // 引用 + 文本合计 > 20 失败
    expect(
      createDerivationSessionRequestSchema.safeParse({
        ...base,
        characters: Array.from({ length: 20 }, () => ({ name: '角色', description: '' })),
        character_refs: Array.from({ length: 1 }, () => ref(uuid()))
      }).success
    ).toBe(false);
    // 旧请求不传 character_refs 仍通过（默认空数组）
    expect(createDerivationSessionRequestSchema.safeParse({ ...base, characters: [{ name: '林远', description: '' }] }).success).toBe(true);
  });

  it('parses version diff payload with node/link/branch arrays', () => {
    const diff = {
      base_version_no: 1,
      target_version_no: 2,
      added_nodes: [node()],
      removed_nodes: [],
      modified_nodes: [],
      added_links: [],
      removed_links: [],
      added_branches: [],
      removed_branches: []
    };
    expect(plotVersionDiffSchema.safeParse(diff).success).toBe(true);
    expect(plotVersionDiffSchema.safeParse({ ...diff, base_version_no: 0 }).success).toBe(false);
  });
});

// M3c-6 T10 因果链契约（因果链体检设计 §5.1）：因果类型 / 节点角色 / 连线 PATCH / 全分支体检。
describe('plot causal contracts (M3c-6 T10)', () => {
  const link = (overrides: Record<string, unknown> = {}) => ({
    id: uuid(),
    tree_id: uuid(),
    source_id: uuid(),
    target_id: uuid(),
    type: 'linear',
    label: null,
    created_at: now,
    ...overrides
  });

  it('接受三种因果类型，拒绝未知值', () => {
    for (const causal of ['cause', 'precondition', 'block']) {
      expect(plotLinkCausalTypeSchema.safeParse(causal).success).toBe(true);
    }
    expect(plotLinkCausalTypeSchema.safeParse('because').success).toBe(false);
    expect(plotLinkCausalTypeSchema.safeParse(null).success).toBe(false);
  });

  it('旧连线响应缺少 causal_type 仍可解析，新响应为 null 或枚举', () => {
    expect(plotLinkSchema.safeParse(link()).success).toBe(true);
    expect(plotLinkSchema.parse(link()).causal_type).toBeUndefined();
    expect(plotLinkSchema.safeParse(link({ causal_type: null })).success).toBe(true);
    expect(plotLinkSchema.safeParse(link({ causal_type: 'cause' })).success).toBe(true);
    expect(plotLinkSchema.safeParse(link({ causal_type: 'reason' })).success).toBe(false);
  });

  it('建连线请求可选因果类型，节点属性接受因果角色且拒绝未知键', () => {
    const source = uuid();
    const target = uuid();
    expect(createPlotLinkRequestSchema.safeParse({ source_id: source, target_id: target, type: 'linear' }).success).toBe(true);
    expect(
      createPlotLinkRequestSchema.safeParse({ source_id: source, target_id: target, type: 'linear', causal_type: 'block' }).success
    ).toBe(true);
    expect(
      createPlotLinkRequestSchema.safeParse({ source_id: source, target_id: target, type: 'linear', causal_type: 'x' }).success
    ).toBe(false);
    expect(plotNodeAttributesSchema.safeParse({ causal_role: 'effect', time_point: '第三夜' }).success).toBe(true);
    expect(plotNodeAttributesSchema.safeParse({ causal_role: 'result' }).success).toBe(false);
    for (const role of ['none', 'cause', 'effect']) {
      expect(plotNodeCausalRoleSchema.safeParse(role).success).toBe(true);
    }
  });

  it('连线 PATCH 至少修改因果类型或标签，允许清除因果类型', () => {
    expect(updatePlotLinkRequestSchema.safeParse({ causal_type: 'cause' }).success).toBe(true);
    expect(updatePlotLinkRequestSchema.safeParse({ causal_type: null }).success).toBe(true);
    expect(updatePlotLinkRequestSchema.safeParse({ label: '伏笔' }).success).toBe(true);
    expect(updatePlotLinkRequestSchema.safeParse({ expected_version: 3 }).success).toBe(false);
    expect(updatePlotLinkRequestSchema.safeParse({ causal_type: 'because' }).success).toBe(false);
  });

  it('因果体检问题与分组响应可解析，branch_id 为空表示主线', () => {
    const issue = {
      code: 'C-01',
      severity: 'error',
      node_id: uuid(),
      link_id: uuid(),
      branch_id: null,
      message: '因果环',
      inferred: true
    };
    expect(plotCausalIssueSchema.safeParse(issue).success).toBe(true);
    expect(plotCausalIssueSchema.safeParse({ ...issue, severity: 'fatal' }).success).toBe(false);
    expect(plotCausalIssueSchema.safeParse({ ...issue, node_id: 'x' }).success).toBe(false);

    const summary = { total: 1, errors: 1, warnings: 0, infos: 0 };
    const group = { branch_id: null, issues: [issue], summary };
    expect(plotCausalCheckupResponseSchema.safeParse({ groups: [group], summary }).success).toBe(true);
    expect(plotCausalCheckupResponseSchema.safeParse({ groups: [group], summary: { ...summary, total: -1 } }).success).toBe(false);
    expect(plotCausalCheckupQuerySchema.safeParse({}).success).toBe(true);
    expect(plotCausalCheckupQuerySchema.safeParse({ branch_id: uuid() }).success).toBe(true);
    expect(plotCausalCheckupQuerySchema.safeParse({ branch_id: 'main' }).success).toBe(false);
  });

  it('导出 schema 升到 v3，导入兼容 v1/v2/v3 且保留因果字段', () => {
    expect(IMPORT_SCHEMA_VERSION).toBe(3);
    const nodeA = uuid();
    const nodeB = uuid();
    const valid = {
      schema_version: 3,
      tree: { title: '因果树' },
      nodes: [{ id: nodeA, title: 'A' }, { id: nodeB, title: 'B' }],
      links: [{ source_id: nodeA, target_id: nodeB, type: 'linear', causal_type: 'precondition' }],
      groups: [],
      branches: []
    };
    expect(importPlotTreeRequestSchema.safeParse(valid).success).toBe(true);
    expect(importPlotTreeRequestSchema.safeParse({ ...valid, schema_version: 2 }).success).toBe(true);
    expect(importPlotTreeRequestSchema.safeParse({ ...valid, schema_version: 1 }).success).toBe(true);
    expect(importPlotTreeRequestSchema.safeParse({ ...valid, schema_version: 4 }).success).toBe(false);
    expect(exportPlotTreeSchema.safeParse({ ...valid, exported_at: now }).success).toBe(true);
    expect(exportPlotTreeSchema.safeParse({ ...valid, schema_version: 2, exported_at: now }).success).toBe(false);
  });
});

describe('plot derive fork contracts (W17)', () => {
  const fork = () => ({
    id: uuid(),
    session_id: uuid(),
    parent_step_id: uuid(),
    fork_index: 1,
    fork_label: '分叉 A',
    status: 'ready',
    result_content: '分叉正文',
    result_event: { title: '突发变故', description: '' },
    result_new_characters: [{ name: '神秘人', description: '身份不明' }],
    result_branches: [
      { id: 'branch_a', label: '追查', description: '' },
      { id: 'branch_b', label: '对峙', description: '' }
    ],
    result_task_id: uuid(),
    last_error: null,
    adopted_node_id: null,
    adopted_branch_id: null,
    adopted_at: null,
    created_at: now,
    updated_at: now
  });

  it('创建分叉限 2–3 条且标签数不超过分叉数', () => {
    const parent = uuid();
    expect(createPlotForksRequestSchema.safeParse({ parent_step_id: parent }).success).toBe(true);
    expect(createPlotForksRequestSchema.parse({ parent_step_id: parent }).count).toBe(2);
    expect(createPlotForksRequestSchema.safeParse({ parent_step_id: parent, count: 3, labels: ['甲', '乙', '丙'] }).success).toBe(true);
    expect(createPlotForksRequestSchema.safeParse({ parent_step_id: parent, count: 1 }).success).toBe(false);
    expect(createPlotForksRequestSchema.safeParse({ parent_step_id: parent, count: 4 }).success).toBe(false);
    expect(createPlotForksRequestSchema.safeParse({ parent_step_id: parent, count: 2, labels: ['甲', '乙', '丙'] }).success).toBe(false);
    expect(createPlotForksRequestSchema.safeParse({ parent_step_id: 'x' }).success).toBe(false);
  });

  it('采纳目标限主树/分支，分支必须带 branch_id', () => {
    expect(adoptPlotForkRequestSchema.parse({}).target).toBe('tree');
    expect(adoptPlotForkRequestSchema.safeParse({ target: 'tree', placement: 'sibling' }).success).toBe(true);
    expect(adoptPlotForkRequestSchema.safeParse({ target: 'branch', branch_id: uuid() }).success).toBe(true);
    expect(adoptPlotForkRequestSchema.safeParse({ target: 'branch' }).success).toBe(false);
    expect(adoptPlotForkRequestSchema.safeParse({ target: 'sideways' }).success).toBe(false);
  });

  it('分叉视图与比较响应对齐结果快照字段', () => {
    expect(plotDeriveForkSchema.safeParse(fork()).success).toBe(true);
    expect(plotDeriveForkSchema.safeParse({ ...fork(), status: 'failed' }).success).toBe(false);
    expect(plotDeriveForkSchema.safeParse({ ...fork(), fork_index: 4 }).success).toBe(false);
    const forks = { session_id: uuid(), forks: [fork()] };
    expect(plotForkCompareResponseSchema.safeParse(forks).success).toBe(true);
    expect(
      adoptPlotForkResponseSchema.safeParse({ fork: fork(), node_ids: [uuid()], version: 3 }).success
    ).toBe(true);
  });

  it('增量建树区间请求要求首末章节', () => {
    const from = uuid();
    expect(createPlotGenerationDiffRequestSchema.safeParse({ from_chapter_id: from, to_chapter_id: uuid() }).success).toBe(true);
    expect(createPlotGenerationDiffRequestSchema.safeParse({ from_chapter_id: from }).success).toBe(false);
    expect(createPlotGenerationDiffRequestSchema.safeParse({ from_chapter_id: 'x', to_chapter_id: uuid() }).success).toBe(false);
  });

  it('差异响应区分新增/修改/待删并保留匹配依据', () => {
    const range = { from_chapter_id: uuid(), to_chapter_id: uuid(), chapter_ids: [uuid()] };
    const item = {
      id: 'add-0',
      change_type: 'added' as const,
      title: '新节点',
      summary: null,
      content: '正文',
      parent_item_id: null,
      parent_node_id: null,
      matched_node_id: null,
      matched_title: null,
      match_reason: null,
      match_score: null,
      changed_fields: []
    };
    const diff = {
      draft_id: uuid(),
      work_id: uuid(),
      status: 'succeeded' as const,
      source_range: range,
      added: [item],
      modified: [
        {
          ...item,
          id: `mod-${uuid()}`.slice(0, 64),
          change_type: 'modified' as const,
          matched_node_id: uuid(),
          matched_title: '旧节点',
          match_reason: 'title' as const,
          match_score: 1,
          changed_fields: ['content' as const]
        }
      ],
      removed: [
        {
          ...item,
          id: `del-${uuid()}`.slice(0, 64),
          change_type: 'removed' as const,
          matched_node_id: uuid(),
          matched_title: '待删'
        }
      ],
      counts: { added: 1, modified: 1, removed: 1 }
    };
    expect(plotGenerationDiffSchema.safeParse(diff).success).toBe(true);
    expect(plotGenerationDiffSchema.safeParse({ ...diff, counts: undefined }).success).toBe(false);
    expect(
      plotGenerationDiffSchema.safeParse({ ...diff, added: [{ ...item, change_type: 'bogus' }] }).success
    ).toBe(false);
    expect(
      plotGenerationDiffSchema.safeParse({ ...diff, added: [{ ...item, match_reason: 'guess' }] }).success
    ).toBe(false);
  });

  it('合并请求默认只追加，逐条应用需显式选择且不允许重复项', () => {
    expect(mergePlotGenerationDiffRequestSchema.parse({})).toEqual({ mode: 'append_only', items: [] });
    expect(
      mergePlotGenerationDiffRequestSchema.safeParse({ mode: 'append_only', items: [{ item_id: 'add-0', action: 'add' }] })
        .success
    ).toBe(true);
    expect(
      mergePlotGenerationDiffRequestSchema.safeParse({ mode: 'append_only', items: [{ item_id: 'mod-1', action: 'update' }] })
        .success
    ).toBe(false);
    expect(mergePlotGenerationDiffRequestSchema.safeParse({ mode: 'apply_selected' }).success).toBe(false);
    expect(
      mergePlotGenerationDiffRequestSchema.safeParse({
        mode: 'apply_selected',
        items: [{ item_id: 'add-0', action: 'update', node_id: uuid() }]
      }).success
    ).toBe(true);
    expect(
      mergePlotGenerationDiffRequestSchema.safeParse({
        mode: 'apply_selected',
        items: [
          { item_id: 'add-0', action: 'add' },
          { item_id: 'add-0', action: 'add' }
        ]
      }).success
    ).toBe(false);
  });

  it('合并响应保留合并前后版本号供一键撤销', () => {
    const response = {
      draft_id: uuid(),
      mode: 'append_only' as const,
      changed: true,
      version: 4,
      pre_merge_version: 2,
      post_merge_version: 3,
      added_node_ids: [uuid()],
      updated_node_ids: [],
      removed_node_ids: [],
      removed_anchors: 0,
      skipped_item_ids: ['mod-x']
    };
    expect(mergePlotGenerationDiffResponseSchema.safeParse(response).success).toBe(true);
    expect(
      mergePlotGenerationDiffResponseSchema.safeParse({ ...response, pre_merge_version: null, post_merge_version: null })
        .success
    ).toBe(true);
    expect(mergePlotGenerationDiffResponseSchema.safeParse({ ...response, version: -1 }).success).toBe(false);
  });

  it('W17 T06：节点落笔状态四态与手改优先字段均可选，旧响应仍可解析', () => {
    expect(plotNodeStatusSchema.options).toEqual(['unwritten', 'writing', 'written', 'finalized']);
    expect(plotNodeSchema.safeParse(node()).success).toBe(true);
    expect(
      plotNodeSchema.safeParse(
        node({
          status: 'written',
          derived_status: 'written',
          manual_status: null,
          status_source: 'derived'
        })
      ).success
    ).toBe(true);
    expect(
      plotNodeSchema.safeParse(node({ status: 'writing', derived_status: 'unwritten', manual_status: 'writing', status_source: 'manual' }))
        .success
    ).toBe(true);
    expect(plotNodeSchema.safeParse(node({ status: 'done' })).success).toBe(false);
    expect(plotNodeSchema.safeParse(node({ status_source: 'guess' })).success).toBe(false);
  });

  it('W17 T06：体检问题与响应结构固定，refresh 查询默认 false', () => {
    const issue = {
      id: 'isolated_node:node-1',
      type: 'isolated_node',
      severity: 'warning',
      node_id: uuid(),
      branch_id: null,
      hint: '节点没有任何关联'
    };
    expect(plotHealthIssueSchema.safeParse(issue).success).toBe(true);
    expect(plotHealthIssueSchema.safeParse({ ...issue, type: 'unknown' }).success).toBe(false);
    expect(plotHealthIssueSchema.safeParse({ ...issue, severity: 'fatal' }).success).toBe(false);
    expect(plotHealthQuerySchema.parse({})).toEqual({ refresh: false });
    expect(plotHealthResponseShape(issue)).toBe(true);
  });

  it('W17 T06：手改状态允许 null 清除手改，响应含生效状态与节点', () => {
    expect(updatePlotNodeStatusRequestSchema.parse({ status: null })).toEqual({ status: null });
    expect(updatePlotNodeStatusRequestSchema.safeParse({}).success).toBe(false);
    expect(updatePlotNodeStatusRequestSchema.safeParse({ status: 'finalized', extra: 1 }).success).toBe(false);
    const response = {
      status: {
        node_id: uuid(),
        status: 'finalized',
        derived_status: 'written',
        manual_status: 'finalized',
        source: 'manual'
      },
      node: node({ status: 'finalized', derived_status: 'written', manual_status: 'finalized', status_source: 'manual' }),
      version: 3
    };
    expect(updatePlotNodeStatusResponseSchema.safeParse(response).success).toBe(true);
    expect(
      updatePlotNodeStatusResponseSchema.safeParse({ ...response, status: { ...response.status, source: 'guess' } }).success
    ).toBe(false);
  });
});

function plotHealthResponseShape(issue: Record<string, unknown>): boolean {
  return plotWorkHealthResponseSchema.safeParse({
    work_id: uuid(),
    tree_id: uuid(),
    generated_at: now,
    cached: false,
    issues: [issue],
    summary: { total: 1, errors: 0, warnings: 1, infos: 0 }
  }).success;
}

// D-4=A（剧情规格闭环 T3.1）：草稿列表查询与响应用例
describe('plot generation list contracts (D-4=A / T3.1)', () => {
  const summary = () => ({
    id: uuid(),
    work_id: uuid(),
    source: 'outline',
    input_chapter_id: null,
    status: 'succeeded',
    task_id: uuid(),
    node_count: 3,
    created_at: now,
    updated_at: now
  });

  it('分页沿用 page + page_size，字符串入参会被强转', () => {
    expect(plotGenerationListQuerySchema.parse({})).toEqual({});
    const parsed = plotGenerationListQuerySchema.parse({ page: '2', page_size: '50' });
    expect(parsed.page).toBe(2);
    expect(parsed.page_size).toBe(50);
    expect(plotGenerationListQuerySchema.safeParse({ page: 0 }).success).toBe(false);
    expect(plotGenerationListQuerySchema.safeParse({ page_size: 101 }).success).toBe(false);
  });

  it('status 过滤支持逗号分隔多值，未知状态被拒', () => {
    expect(plotGenerationListQuerySchema.parse({ status: 'pending' }).status).toEqual(['pending']);
    expect(plotGenerationListQuerySchema.parse({ status: 'pending, succeeded ' }).status).toEqual([
      'pending',
      'succeeded'
    ]);
    expect(plotGenerationListQuerySchema.safeParse({ status: 'pending,bogus' }).success).toBe(false);
    expect(plotGenerationListQuerySchema.safeParse({ status: '' }).success).toBe(false);
  });

  it('列表项只含实体既有字段 + 节点数，状态覆盖已采纳 / 已丢弃', () => {
    expect(plotGenerationDraftSummarySchema.safeParse(summary()).success).toBe(true);
    expect(plotGenerationDraftSummarySchema.safeParse({ ...summary(), status: 'committed' }).success).toBe(true);
    expect(plotGenerationDraftSummarySchema.safeParse({ ...summary(), status: 'discarded' }).success).toBe(true);
    expect(plotGenerationDraftSummarySchema.safeParse({ ...summary(), node_count: -1 }).success).toBe(false);
    expect(plotGenerationDraftSummarySchema.safeParse({ ...summary(), status: 'adopted' }).success).toBe(false);
    // 列表项不携带 input_text / payload：多余键被剥离，不会落进响应
    expect(plotGenerationDraftSummarySchema.parse({ ...summary(), input_text: '不应出现在列表' })).not.toHaveProperty(
      'input_text'
    );
  });

  it('列表响应回显 total / page / page_size，空列表可解析', () => {
    const response = { drafts: [summary()], total: 1, page: 1, page_size: 20 };
    expect(plotGenerationListResponseSchema.safeParse(response).success).toBe(true);
    expect(plotGenerationListResponseSchema.safeParse({ drafts: [], total: 0, page: 1, page_size: 20 }).success).toBe(
      true
    );
    expect(plotGenerationListResponseSchema.safeParse({ ...response, page: 0 }).success).toBe(false);
    expect(plotGenerationListResponseSchema.safeParse({ ...response, total: -1 }).success).toBe(false);
  });
});
