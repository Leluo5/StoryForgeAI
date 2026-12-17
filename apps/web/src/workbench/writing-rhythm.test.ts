import { describe, expect, it } from 'vitest';
import { computeRhythm, formatFocusDuration, formatTargetProgress } from './writing-rhythm';

describe('writing rhythm (W19 T07)', () => {
  it('computes session words, revision density and target progress locally', () => {
    const snapshot = computeRhythm({
      baselineWords: 1000, currentWords: 2500, focusMs: 90_000, pendingRevisions: 3, wordTarget: 5000
    });
    expect(snapshot.sessionWords).toBe(1500);
    expect(snapshot.revisionDensity).toBe(1.2);
    expect(snapshot.targetProgress).toBe(0.5);
    expect(snapshot.targetReached).toBe(false);
  });

  it('never reports negative session words and treats zero target as unset', () => {
    const snapshot = computeRhythm({ baselineWords: 800, currentWords: 500, focusMs: -5, pendingRevisions: 2, wordTarget: 0 });
    expect(snapshot.sessionWords).toBe(0);
    expect(snapshot.focusMs).toBe(0);
    expect(snapshot.targetProgress).toBeNull();
    expect(snapshot.revisionDensity).toBe(4);
    expect(formatTargetProgress(snapshot)).toBe('未设目标');
  });

  it('caps progress at 100% and formats durations without seconds', () => {
    const snapshot = computeRhythm({ baselineWords: 0, currentWords: 6000, focusMs: 3_780_000, pendingRevisions: 0, wordTarget: 5000 });
    expect(snapshot.targetProgress).toBe(1);
    expect(snapshot.targetReached).toBe(true);
    expect(formatTargetProgress(snapshot)).toBe('100%');
    expect(formatFocusDuration(snapshot.focusMs)).toBe('1 时 3 分');
    expect(formatFocusDuration(30_000)).toBe('不足 1 分');
    expect(formatFocusDuration(600_000)).toBe('10 分');
  });
});
