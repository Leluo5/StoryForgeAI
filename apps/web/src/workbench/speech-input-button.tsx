import { Button } from '@storyforge/ui';
import { useSpeechInput, type SpeechRecognitionCtor } from './use-speech-input';

// W19 T09 · 语音输入入口（工作台强化设计 §七）
// 关闭态不渲染；不支持时按钮禁用并提示系统输入法，不报错。
interface Props {
  enabled: boolean;
  onText(text: string): void;
  /** 测试注入 */
  ctor?: SpeechRecognitionCtor | undefined;
}

export function SpeechInputButton({ enabled, onText, ctor }: Props) {
  const speech = useSpeechInput({ enabled, onText, ctor });
  if (!enabled) return null;
  return <span className="speech-input">
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={speech.listening}
      aria-label={speech.listening ? '停止语音输入' : '语音输入'}
      disabled={!speech.supported}
      onClick={() => (speech.listening ? speech.stop() : speech.start())}
    >
      {speech.listening ? '停止语音' : '语音输入'}
    </Button>
    {speech.error ? <span role="alert" className="speech-input__error">{speech.error}</span> : null}
  </span>;
}
