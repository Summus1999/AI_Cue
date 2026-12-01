import type { RefObject } from 'react';
import { ArrowUp, Mic, ScanLine, Square } from 'lucide-react';
import type { PromptMode } from '../../store/config';
import WaveformVisualizer from '../WaveformVisualizer';

interface Props {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  mode: PromptMode;
  desktop: boolean;
  recording: boolean;
  recordingTime: string;
  generating: boolean;
  ended: boolean;
  onChange: (text: string) => void;
  onRecord: () => void;
  onCapture: () => void;
  onStop: () => void;
  onSend: () => void;
}

export function WorkspaceComposer({
  inputRef,
  value,
  mode,
  desktop,
  recording,
  recordingTime,
  generating,
  ended,
  onChange,
  onRecord,
  onCapture,
  onStop,
  onSend,
}: Props) {
  const source = mode === 'interviewer' ? '麦克风' : '电脑音频';
  const canSend = desktop && !ended && !recording && Boolean(value.trim());
  const recordLabel = recording ? '停止录音' : `录制${source}`;
  const sendLabel = generating ? '停止当前回答并发送新问题' : '发送问题';
  return (
    <footer className="composer-wrap" data-interactive="true">
      <div className="composer">
        <textarea
          ref={inputRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label={mode === 'interviewer' ? '输入回答' : '输入面试问题'}
          rows={2}
          disabled={ended}
          placeholder={
            ended ? '面试已结束' : mode === 'interviewer' ? '在这里写下你的回答…' : '在这里输入面试问题…'
          }
          onKeyDown={(e) => {
            // 中文输入法会用回车确认候选词，组合输入结束前不能触发发送。
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (canSend) onSend();
            }
          }}
        />
        <div className="composer-tools">
          <button
            className="input-tool"
            disabled={!desktop || ended}
            aria-pressed={recording}
            title={desktop ? recordLabel : '录音需使用桌面端'}
            onClick={onRecord}
          >
            {recording ? <Square size={15} /> : <Mic size={16} />}
            {recording ? '停止录音' : '语音'}
          </button>
          {recording ? (
            <span className="recording-meter">
              <WaveformVisualizer
                mode="bar"
                width={38}
                height={18}
                color="#ba3744"
                isActive
                sensitivity={2}
              />
              {recordingTime}
            </span>
          ) : (
            <button
              className="input-tool"
              onClick={onCapture}
              disabled={!desktop || generating || ended}
              title={desktop ? '区域截图' : '区域截图需使用桌面端'}
            >
              <ScanLine size={16} />
              截图
            </button>
          )}
          <div className="composer-submit">
            {generating && (
              <button className="input-tool" onClick={onStop} disabled={recording} title="停止当前回答">
                <Square size={15} />
                停止
              </button>
            )}
            <button
              className="send-button"
              disabled={!canSend}
              onClick={onSend}
              title={desktop ? sendLabel : '发送问题需使用桌面端'}
            >
              <ArrowUp size={16} />
              发送
            </button>
          </div>
        </div>
      </div>
      <p className="composer-hint">
        {desktop ? (
          <>
            Enter 发送<span>·</span>Shift + Enter 换行
          </>
        ) : (
          '桌面端支持发送问题、录音和截图'
        )}
      </p>
    </footer>
  );
}
