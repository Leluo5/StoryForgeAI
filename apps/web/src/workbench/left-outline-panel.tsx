// ============================================================================
// M3c-9 T03 · 左栏「大纲」面板（首版只读空态）
// 依据：docs/04-功能交付档案/M3c-9-章节导航/02-技术方案.md §五、§6.3
//
// 数据源口径（O1）：设计为 novel.structured.outline，本仓库暂无该字段/契约，
// 首版只渲染空态兜底；不新建大纲编辑器，不进编辑器、不触发重排或装饰层重算。
// ============================================================================

export function LeftOutlinePanel() {
  return (
    <section className="left-outline" aria-label="作品大纲">
      <p className="left-outline__empty">暂无大纲。</p>
      <p className="left-outline__hint">大纲数据源接入后在此只读展示，不影响正文与选区。</p>
    </section>
  );
}
