# BUG 修复报告：BUG-2026-1230-09 · 深色 axe 逐状态暴露批次与 m3c5 status 歧义

> 版本：v1.0 · 状态：已修复，CI 待验证（2026-12-30）
> 所属阶段：无障碍深色对比度批次收尾 + E2E 定位歧义收敛
> 缺陷编号：BUG-2026-1230-09 · 严重度：中（阻断 CI 浏览器 E2E 必需检查）

---

## 一、背景：axe「打地鼠」机制

`m5-accessibility` 的全页扫描按状态顺序执行，**audit 遇到首个违规状态即抛错停止** —— 每修复一个状态，下一轮 CI 才暴露下一个。已修序列：dark-knowledge（BUG-08 徽章）→ dark-agents（BUG-08 §2.3 默认角标）→ 本轮 **dark-workflows**。

## 二、本轮修复

### 2.1 dark-workflows：工作流卡片深色对比度（axe 明细实证 x4）

CI 明细（深色卡片底 `--bg-secondary` #1e293b 上）：

| 节点 | 前景 | 实测 | 修复后 |
| --- | --- | --- | --- |
| `.workflow-card__action--danger`（删除按钮） | #b91c1c（--btn-danger-bg-hover 深色解析） | 2.26:1 | `--danger-500` = 5.25:1 |
| `.workflow-card__versions-toggle`（查看版本历史） | #6366f1（--accent 深色解析） | 3.27:1 | `--brand-400` = 7.3:1 |

[workflows-page.css](../../apps/web/src/agent/workflows-page.css) 末尾追加 `[data-theme='dark']` 覆写（浅色不受影响），附对比度实测注释。

### 2.2 m3c5-knowledge-refs :86：`getByRole('status')` strict mode 歧义

CI 连续两轮稳定复现；本地通过。错误现场（CI 日志）显示页面上同时存在 **3 个 role=status**：删除完成提示（`kb-mgr__batch-result`）与列表刷新加载态（`kb-mgr__state` + `sf-spinner`）。CI 机器较慢时加载态与提示短暂并存 → strict mode 拒绝歧义定位；本地快则加载态已消失。

修复：定位收敛为 `getByRole('status').filter({ hasText: /删除完成/ })` —— 验收点不变（仍断言删除完成提示出现），仅消除歧义，非放宽断言。

## 三、验证证据

- m3c5 本地复验：`playwright test m3c5-knowledge-refs` → 2 passed（合并修复前后均过，佐证时序性）
- dark-workflows 依赖 CI 数据态与扫描顺序，交 CI 覆盖验证
- `pnpm quality` 通过

## 四、边界与遗留

- 打地鼠可能继续：若下一轮 CI 暴露 dark-settings / dark-models 等状态，按同一口径（[W3 阻断明细] 的实测色值 → 深色档令牌覆写）继续收敛；全部状态通过后该批次关闭。
- 建议后续批次：为 ui/页面级 accent/danger 文字色建立深色对照表，一次性消除「accent-600/accent 组合在深色底」的同类债务（含 BUG-08 遗留的 sf-badge--brand）。
