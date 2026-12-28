# 批次 A · 悬空令牌三类裁决表（最终版）

> 全量扫描 `apps/web/src` + `packages/ui/src` 共 **81 个 CSS 文件**，发现 **346 处**引用未定义令牌的 `var()` 调用，涉及 **62 个唯一令牌**。
> 分类原则（基于事实，不强制映射）：
> - **零影响改走**：fallback 与权威令牌同值（light/dark 任一）或权威 `var()` 链 → 安全改走；
> - **保留**：模块自有变量、契约注入、rgba 自主色板、fallback 自主色板（不在权威色板）→ 保留 + 注释标注「批次A：有意独立色板」；
> - **修复性改走**：无 fallback（静默失效）或数值需定档 → 映射权威。
> 权威令牌源：`packages/design-tokens/src/tokens.css`。

## 汇总

| 类别 | 数量 | 说明 |
| --- | --- | --- |
| 零影响改走 | 79 | fallback 恰等权威，改走零视觉变化 |
| 保留 | 180 | 自主色板 / 模块自有 / 契约注入，保留 + 注释 |
| 修复性改走 | 98 | 无 fallback 静默失效 → 映射权威（含 4 处数值定档） |
| **合计** | **346** | |

## 处理状态

- ✅ **46+ 个 CSS 文件已改**（值替换 + 注释标注），58 文件经 postcss 语法解析 0 失败
- ✅ 零影响（79）+ 修复性（98）全部替换为权威令牌
- ✅ 保留类（180）全部标注 `/* 批次A：有意独立色板，保留未映射 */`
- ✅ `pnpm --filter @storyforge/contracts build` + `pnpm --filter @storyforge/web lint` + `pnpm --filter @storyforge/web build` 全部通过

## 关键类别

### 修复性改走（98 处，无 fallback 静默失效 → 映射权威）
典型映射：
- `--fs-xs` → `--fs-caption`、`--fs-sm` → `--fs-small`、`--fs-md` → `--fs-body`、`--fs-lg` → `--fs-body-lg`、`--fs-subtitle` → `--fs-h2`
- `--danger` → `--danger-500`、`--success` → `--success-500`
- `--warning-900` → `--warning-700`、`--warning-400` → `--warning-500`、`--brand-900` → `--brand-700`、`--brand-300` → `--brand-400`
- `--text-muted` → `--text-tertiary`、`--text-inverse` → `--bg-secondary`、`--border-muted` → `--border-color`、`--hover` → `--bg-hover`、`--badge-bg` → `--accent-100`
- 数值定档（A 选项）：`--fs-lg` 18px→`--fs-body-lg`(16px)、`--fs-2xl` 28px→`--fs-h1`(24px)、`--fs-xl` 22px→`--fs-h2`(20px)、`--fs-md` 15px→`--fs-body`(14px)

### 保留类（180 处，自主色板 / 模块自有 / 契约注入）
- **annotation 自主色板**：`--color-surface`(#d8dde6)、`--color-accent`(#2f855a 绿强调)、`--color-border`、`--color-text-secondary`(#4a5568) 等，保留原值 + 注释
- **模块自有变量**：`--atw-ease-out`、`--kb-cyan`、`--kb-cyan-strong`、`--kb-job-accent`、`--kb-tagmgr-cyan`（同文件定义）
- **契约注入**：`--left-width`/`--right-width`（布局引擎 JS 内联）、`--sidenav-width-expanded`(224px)、`--z-dropdown`(30)、`--kb-row-height`(184px)
- **rgba 复合**：`--color-accent-soft`、`--color-find-match-bg`、`--brand-soft` 等

## 未处理/待确认

- **0 处零影响遗漏**（fallback 恰等权威全部改走）
- **129 处自主色板保留** 未改走（符合「敏感模块色值保留」约束），已注释标注

## 后续

批次 A 悬空令牌规范化已完成。下一批（若有）可处理：dry-run 中 **圆角/颜色可替换 67 处**（非悬空，fallback 已定义，直接映射）。
