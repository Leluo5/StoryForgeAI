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

  // 剧情 T1.3 / F-06（D-1=A 开关成对）：聊天室补齐同名后端键，plot.chatRoom 不再是纯前端 web-only；
  // 前端键默认关，服务端快照优先（见 chat-room-flag.test.ts）
  it('PLOT_CHAT_ROOM ↔ plot.chatRoom 按 dual 成对登记，前端键默认关（剧情 T1.3）', () => {
    expect(RUNTIME_FLAG_BINDINGS.find((binding) => binding.envKey === 'PLOT_CHAT_ROOM')).toMatchObject({
      webFlag: 'plot.chatRoom',
      kind: 'dual'
    });
    expect(RUNTIME_FLAG_BINDINGS.find((binding) => binding.webFlag === 'plot.chatRoom')?.envKey).toBe('PLOT_CHAT_ROOM');
    expect(DEFAULT_FEATURE_FLAGS['plot.chatRoom']).toBe(false);
  });

  // R-2（实验功能设置入口）：设置页「实验功能」分组的第二道门，前后端成对、前端键默认关
  it('SETTINGS_EXPERIMENTAL ↔ settings.experimental 按 dual 成对登记，前端键默认关（R-2）', () => {
    expect(RUNTIME_FLAG_BINDINGS.find((binding) => binding.envKey === 'SETTINGS_EXPERIMENTAL')).toMatchObject({
      webFlag: 'settings.experimental',
      kind: 'dual'
    });
    expect(RUNTIME_FLAG_BINDINGS.find((binding) => binding.webFlag === 'settings.experimental')?.envKey).toBe(
      'SETTINGS_EXPERIMENTAL'
    );
    expect(DEFAULT_FEATURE_FLAGS['settings.experimental']).toBe(false);
  });

  // T4.3：知识库与推荐域 dual 键前后端成对登记，前端同名键默认关（关闭态与改造前一致）
  it('知识库与推荐 dual 键前后端成对登记，前端键默认关', () => {
    const pairs: Array<[string, string]> = [
      ['KNOWLEDGE_TAG_V2', 'knowledge-tag-v2'],
      ['KNOWLEDGE_INJECTION', 'knowledge-injection'],
      ['KNOWLEDGE_PREVIEW', 'knowledge.preview'],
      ['RECOMMENDATION_V1', 'knowledge.recommend']
    ];
    for (const [envKey, webFlag] of pairs) {
      expect(RUNTIME_FLAG_BINDINGS.find((binding) => binding.envKey === envKey), envKey).toMatchObject({
        webFlag,
        kind: 'dual'
      });
      expect(RUNTIME_FLAG_BINDINGS.find((binding) => binding.webFlag === webFlag)?.envKey, webFlag).toBe(envKey);
      expect(DEFAULT_FEATURE_FLAGS[webFlag as keyof typeof DEFAULT_FEATURE_FLAGS], webFlag).toBe(false);
    }
    // 引用展示为纯前端键（无服务端同名开关），同样默认关
    expect(RUNTIME_FLAG_BINDINGS.find((binding) => binding.webFlag === 'knowledge-refs')).toMatchObject({
      envKey: null,
      kind: 'web-only'
    });
    expect(DEFAULT_FEATURE_FLAGS['knowledge-refs']).toBe(false);
  });
});
