import { afterEach, describe, expect, it } from 'vitest';
import { readEditorTheme, resetEditorThemeForTest, writeEditorTheme } from './appearance-setting';

afterEach(() => resetEditorThemeForTest());

describe('editor theme preference (W3 6f)', () => {
  it('persists paper/default per device and defaults to default', () => {
    expect(readEditorTheme()).toBe('default');
    writeEditorTheme('paper');
    expect(readEditorTheme()).toBe('paper');
    writeEditorTheme('night');
    expect(readEditorTheme()).toBe('night');
    writeEditorTheme('default');
    expect(readEditorTheme()).toBe('default');
  });
});
