// W19 T09 · 语音输入与降级（工作台强化设计 §七）
// 优先浏览器 Web Speech API；不支持时返回 supported=false 并由 UI 提示系统输入法，不报错。
// 默认关闭：只有作者显式开启一次会话后才创建识别器；关闭后立即停止并释放。
import { useCallback, useEffect, useRef, useState } from 'react';

export interface SpeechResultAlternative {
  transcript: string;
}
export interface SpeechResult {
  isFinal: boolean;
  0: SpeechResultAlternative;
}
export interface SpeechResultEvent {
  resultIndex: number;
  results: { length: number; [index: number]: SpeechResult };
}
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?(): void;
}
export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

/** 取浏览器识别器构造器；不支持（Firefox/部分内嵌）返回 undefined */
export function resolveSpeechRecognitionCtor(scope: unknown = globalThis): SpeechRecognitionCtor | undefined {
  const candidate = scope as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor } | undefined;
  return candidate?.SpeechRecognition ?? candidate?.webkitSpeechRecognition;
}

export interface SpeechInputOptions {
  /** 功能开关：关闭时不创建识别器 */
  enabled: boolean;
  /** 识别到最终文本（追加到光标处由调用方决定） */
  onText(text: string): void;
  /** 测试注入 */
  ctor?: SpeechRecognitionCtor | undefined;
  scope?: unknown;
}

export interface SpeechInputState {
  supported: boolean;
  listening: boolean;
  error: string;
  start(): void;
  stop(): void;
}

export function useSpeechInput(options: SpeechInputOptions): SpeechInputState {
  const ctor = options.ctor ?? resolveSpeechRecognitionCtor(options.scope);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const onText = useRef(options.onText);
  onText.current = options.onText;

  const stop = useCallback(() => {
    recognition.current?.stop();
    setListening(false);
  }, []);

  const start = useCallback(() => {
    if (!options.enabled) return;
    if (!ctor) {
      setError('当前浏览器不支持语音输入，请使用系统输入法');
      return;
    }
    if (listening) return;
    setError('');
    const instance = recognition.current ?? new ctor();
    instance.lang = 'zh-CN';
    instance.continuous = true;
    instance.interimResults = false;
    instance.onresult = (event) => {
      let text = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result?.isFinal) text += result[0]?.transcript ?? '';
      }
      if (text) onText.current(text);
    };
    instance.onerror = (event) => {
      setError(event?.error === 'not-allowed' ? '麦克风权限被拒绝' : '语音识别失败，请改用输入法');
      setListening(false);
    };
    instance.onend = () => setListening(false);
    recognition.current = instance;
    try {
      instance.start();
      setListening(true);
    } catch {
      setError('语音识别启动失败，请改用输入法');
      setListening(false);
    }
  }, [ctor, listening, options.enabled]);

  // 关闭开关或卸载时停止，避免后台占用麦克风
  useEffect(() => {
    if (!options.enabled) return;
    return () => {
      recognition.current?.abort?.();
      recognition.current = null;
    };
  }, [options.enabled]);

  return { supported: Boolean(ctor), listening, error, start, stop };
}
