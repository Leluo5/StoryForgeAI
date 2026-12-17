import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { resolveSpeechRecognitionCtor, useSpeechInput, type SpeechRecognitionCtor, type SpeechRecognitionLike } from './use-speech-input';

class FakeRecognition implements SpeechRecognitionLike {
  static instances: FakeRecognition[] = [];
  lang = '';
  continuous = false;
  interimResults = false;
  onresult: SpeechRecognitionLike['onresult'] = null;
  onerror: SpeechRecognitionLike['onerror'] = null;
  onend: SpeechRecognitionLike['onend'] = null;
  started = 0;
  stopped = 0;
  constructor() { FakeRecognition.instances.push(this); }
  start(): void { this.started += 1; }
  stop(): void { this.stopped += 1; this.onend?.(); }
  abort(): void { this.stopped += 1; }
  emit(text: string): void {
    this.onresult?.({
      resultIndex: 0,
      results: Object.assign([{ isFinal: true, 0: { transcript: text } }], { length: 1 })
    } as never);
  }
}

describe('speech input (W19 T09)', () => {
  it('resolves the constructor from either vendor prefix and reports unsupported browsers', () => {
    const ctor = FakeRecognition as unknown as SpeechRecognitionCtor;
    expect(resolveSpeechRecognitionCtor({ SpeechRecognition: ctor })).toBe(ctor);
    expect(resolveSpeechRecognitionCtor({ webkitSpeechRecognition: ctor })).toBe(ctor);
    expect(resolveSpeechRecognitionCtor({})).toBeUndefined();
    const { result } = renderHook(() => useSpeechInput({ enabled: true, onText: vi.fn(), scope: {} }));
    expect(result.current.supported).toBe(false);
    act(() => result.current.start());
    expect(result.current.error).toContain('不支持语音输入');
  });

  it('streams final transcripts and stops on demand', () => {
    FakeRecognition.instances = [];
    const onText = vi.fn();
    const { result } = renderHook(() => useSpeechInput({
      enabled: true,
      onText,
      ctor: FakeRecognition as unknown as SpeechRecognitionCtor
    }));
    act(() => result.current.start());
    expect(result.current.listening).toBe(true);
    const recognition = FakeRecognition.instances[0]!;
    expect(recognition.lang).toBe('zh-CN');
    act(() => recognition.emit('雨夜'));
    expect(onText).toHaveBeenCalledWith('雨夜');
    act(() => result.current.stop());
    expect(result.current.listening).toBe(false);
  });

  it('surfaces permission errors and stays closed when the switch is off', () => {
    FakeRecognition.instances = [];
    const { result } = renderHook(() => useSpeechInput({
      enabled: true, onText: vi.fn(), ctor: FakeRecognition as unknown as SpeechRecognitionCtor
    }));
    act(() => result.current.start());
    act(() => FakeRecognition.instances[0]!.onerror?.({ error: 'not-allowed' }));
    expect(result.current.error).toBe('麦克风权限被拒绝');
    expect(result.current.listening).toBe(false);

    const disabled = renderHook(() => useSpeechInput({
      enabled: false, onText: vi.fn(), ctor: FakeRecognition as unknown as SpeechRecognitionCtor
    }));
    act(() => disabled.result.current.start());
    expect(disabled.result.current.listening).toBe(false);
  });
});
