import { describe, expect, it } from 'vitest';
import { captureRestoreIntent, resolveRestoreIntent } from './restore';

describe('resolveRestoreIntent', () => {
  it('restores the recorded intent when there is no manual change (§3.9)', () => {
    expect(resolveRestoreIntent({ left: true, right: false }, null)).toEqual({ left: true, right: false });
  });

  it('prefers manual changes when the user opened a sidebar during focus mode (§3.9 以用户最新为准)', () => {
    expect(resolveRestoreIntent({ left: true, right: false }, { left: false, right: true })).toEqual({ left: false, right: true });
  });

  it('keeps intent for the side the user did not touch', () => {
    expect(resolveRestoreIntent({ left: false, right: false }, { left: true, right: false })).toEqual({ left: true, right: false });
  });
});

describe('captureRestoreIntent', () => {
  it('captures the current expanded state on entering focus mode', () => {
    expect(captureRestoreIntent({ left: true, right: true })).toEqual({ left: true, right: true });
    expect(captureRestoreIntent({ left: false, right: true })).toEqual({ left: false, right: true });
  });
});
