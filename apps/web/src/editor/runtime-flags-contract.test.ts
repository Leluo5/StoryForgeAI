import { describe, expect, it } from 'vitest';
import { RUNTIME_FLAG_BINDINGS, validateRuntimeFlagBindings } from '@storyforge/contracts';
import { DEFAULT_FEATURE_FLAGS } from './feature-flags';

// 契约断言（技术方案 v1.0 §5.1 / §9.2 C2）：绑定表声明的 webFlag 必须真实存在于
// DEFAULT_FEATURE_FLAGS，且 dual 项必须双向同名可查——防止任一侧改名后映射静默失效。
describe('RUNTIME_FLAG_BINDINGS ↔ DEFAULT_FEATURE_FLAGS', () => {
  it('绑定表不变量通过', () => {
    expect(validateRuntimeFlagBindings()).toEqual([]);
  });

  it('每个声明的 webFlag 都存在于 DEFAULT_FEATURE_FLAGS', () => {
    const known = new Set<string>(Object.keys(DEFAULT_FEATURE_FLAGS));
    const declared = RUNTIME_FLAG_BINDINGS.flatMap((binding) =>
      binding.webFlag === null ? [] : [binding.webFlag as string]
    );
    const missing = declared.filter((webFlag) => !known.has(webFlag));
    expect(missing).toEqual([]);
  });

  it('dual 绑定可从前端名字反查回 env 键（PLOT_FORESHADOW ↔ plot.foreshadow）', () => {
    const dual = RUNTIME_FLAG_BINDINGS.find((binding) => binding.envKey === 'PLOT_FORESHADOW');
    expect(dual).toMatchObject({ webFlag: 'plot.foreshadow', kind: 'dual' });
    const byWebFlag = RUNTIME_FLAG_BINDINGS.find((binding) => binding.webFlag === 'plot.foreshadow');
    expect(byWebFlag?.envKey).toBe('PLOT_FORESHADOW');
  });
});
