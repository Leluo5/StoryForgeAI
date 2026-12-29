import jsxA11y from 'eslint-plugin-jsx-a11y';
import parser from '@typescript-eslint/parser';

// W3 T2：静态无障碍门禁。仅启用 eslint-plugin-jsx-a11y recommended 规则集，
// 不引入 typescript-eslint 的代码风格规则，保持 lint 范围聚焦无障碍
// （其余质量门禁由 tsc --noEmit 与 vitest 承担）。
const a11yRules = {
  ...(jsxA11y.flatConfigs?.recommended?.rules ?? jsxA11y.configs.recommended.rules),
  // label>span>strong 的三层文本结构超出默认 depth=2 的文本探测范围，放宽到 4
  'jsx-a11y/label-has-associated-control': ['error', { depth: 4 }]
};

export default [
  {
    ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'src/**/*.test.tsx', 'src/**/*.test.ts']
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'jsx-a11y': jsxA11y },
    rules: a11yRules,
    languageOptions: {
      parser,
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: { jsx: true }
      }
    }
  }
];
