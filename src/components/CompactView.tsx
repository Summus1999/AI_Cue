// 紧凑模式视图组件
import { AudioLines, MousePointer2, X, Maximize2 } from 'lucide-react';
import type { PromptMode } from '../store/config';

interface CompactViewProps {
  latestAIMessage: string | null;    // 最新一条 AI 回答的内容
  isStreaming: boolean;               // 是否正在流式输出
  onExpand: () => void;               // 展开回完整模式
  onClose: () => void;                // 关闭应用
  passthroughActive: boolean;         // 穿透模式状态
  onTogglePassthrough: () => void;    // 切换穿透模式
  promptMode?: PromptMode;            // 当前 Prompt 模式，cheat 模式使用特殊渲染
  // 增强状态指示器
  isRecording?: boolean;
  recordingDuration?: number;          // 录音秒数
  targetPosition?: string;             // 目标岗位
  targetCompany?: string;              // 目标公司
  isInterviewMode?: boolean;           // 面试官模式
}

// 格式化秒数为 MM:SS
function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

/**
 * 截断内容，替换代码块为占位符
 */
function truncateContent(content: string, maxLength: number = 200): { text: string; isTruncated: boolean } {
  // 替换代码块为占位符
  let processed = content.replace(/```[\s\S]*?```/g, '[代码块]');

  if (processed.length <= maxLength) {
    return { text: processed, isTruncated: false };
  }
  return { text: processed.slice(0, maxLength) + '...', isTruncated: true };
}

// cheat 模式下解析 AI 输出：首行为摘要，- 开头为要点，【】内为高亮
function parseCheatContent(content: string): { summary: string; bullets: string[] } | null {
  const lines = content.split('\n').filter(l => l.trim());
  if (lines.length === 0) return null;

  const summary = lines[0].trim();
  const bullets = lines.slice(1)
    .filter(l => l.trim().startsWith('-') || l.trim().startsWith('•'))
    .map(l => l.replace(/^[-•]\s*/, '').trim());

  if (bullets.length === 0) return null;
  return { summary, bullets };
}

// 渲染【】包裹的关键术语为高亮span
function renderHighlightedText(text: string): React.ReactNode {
  const parts = text.split(/(【[^】]*】)/g);
  return parts.map((part, i) => {
    if (part.startsWith('【') && part.endsWith('】')) {
      return <span key={i} className="text-cue-600 font-semibold">{part.slice(1, -1)}</span>;
    }
    return <span key={i}>{part}</span>;
  });
}

export default function CompactView({
  latestAIMessage,
  isStreaming,
  onExpand,
  onClose,
  passthroughActive,
  onTogglePassthrough,
  promptMode,
  isRecording,
  recordingDuration,
  targetPosition,
  targetCompany,
  isInterviewMode,
}: CompactViewProps) {
  const isCheat = promptMode === 'cheat';
  const maxLen = isCheat ? 300 : 200;
  const { text, isTruncated } = latestAIMessage
    ? truncateContent(latestAIMessage, maxLen)
    : { text: '', isTruncated: false };

  const cheatParsed = isCheat && latestAIMessage ? parseCheatContent(latestAIMessage) : null;

  // 标题区状态文本
  const statusLabel = targetPosition
    ? `${targetCompany ? targetCompany + ' · ' : ''}${targetPosition}`
    : '紧凑模式';

  return (
    <div className="compact-view w-full h-full bg-white text-cue-900 overflow-hidden rounded-xl border border-cue-200">
      {/* 精简标题栏 */}
      <div
        data-tauri-drag-region
        className="flex items-center justify-between h-8 px-2 bg-cue-50 border-b border-cue-200 select-none shrink-0"
      >
        {/* 左侧拖拽区域 — 显示状态指示器 */}
        <div data-tauri-drag-region className="flex-1 h-full flex items-center gap-1.5 min-w-0">
          <AudioLines size={15} className="pointer-events-none text-cue-600" />
          {/* 录音指示灯 */}
          {isRecording && (
            <span className="flex-shrink-0 w-2 h-2 rounded-full bg-red-500 animate-pulse" title="录音中" />
          )}
          {/* 录音时长 */}
          {isRecording && recordingDuration !== undefined && (
            <span className="text-[10px] text-red-500 font-mono">{formatDuration(recordingDuration)}</span>
          )}
          {/* 流式生成中光标 */}
          {isStreaming && !isRecording && (
            <span className="text-[10px] text-cue-500">生成中</span>
          )}
          {/* 面试官模式标记 */}
          {isInterviewMode && (
            <span className="text-[10px] px-1 py-0.5 rounded bg-cue-200/50 text-cue-700">面试官</span>
          )}
          {/* 目标信息 */}
          <span className="text-[10px] text-cue-500 truncate">{statusLabel}</span>
        </div>

        {/* 右侧按钮 */}
        <div className="flex items-center gap-0.5">
          {/* 展开按钮 */}
          <button
            onClick={onExpand}
            className="flex items-center justify-center w-7 h-7 rounded hover:bg-cue-200/50 transition-colors duration-150"
            title="展开为完整模式"
          >
            <Maximize2 className="w-3 h-3 text-cue-700" />
          </button>

          {/* 穿透模式开关 */}
          <button
            onClick={onTogglePassthrough}
            aria-pressed={passthroughActive}
            className={`flex items-center justify-center w-7 h-7 rounded transition-colors ${
              passthroughActive 
                ? 'bg-cue-600 text-white'
                : 'text-cue-700 hover:bg-cue-200/50'
            }`}
            title={passthroughActive ? '点击穿透：开启' : '点击穿透：关闭'}
          >
            <MousePointer2 size={13} />
          </button>

          {/* 关闭按钮 */}
          <button
            onClick={onClose}
            className="flex items-center justify-center w-7 h-7 rounded hover:bg-red-900/30 transition-colors duration-150"
            title="关闭"
          >
            <X className="w-3 h-3 text-cue-700 hover:text-red-500" />
          </button>
        </div>
      </div>

      {/* 内容区域 */}
      <div
        data-interactive={latestAIMessage ? true : undefined}
        className="compact-content flex-1 overflow-y-auto p-3 scrollbar-hide"
        onDoubleClick={onExpand}
      >
        {latestAIMessage ? (
          <div className="text-sm leading-relaxed text-cue-900">
            {cheatParsed ? (
              // cheat 模式：摘要 + 要点列表，【】内高亮
              <div className="space-y-1.5">
                <p className="font-semibold text-cue-950">
                  {renderHighlightedText(cheatParsed.summary)}
                </p>
                <ul className="space-y-1">
                  {cheatParsed.bullets.map((bullet, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <span className="text-cue-500 mt-0.5 text-xs">&#8226;</span>
                      <span className="text-cue-800">{renderHighlightedText(bullet)}</span>
                    </li>
                  ))}
                </ul>
                {isStreaming && <span className="streaming-cursor" />}
              </div>
            ) : (
              <span>{text}</span>
            )}
            {!cheatParsed && isStreaming && <span className="streaming-cursor" />}
            {isTruncated && (
              <button
                onClick={onExpand}
                className="ml-1 text-cue-600 hover:text-cue-700 cursor-pointer underline underline-offset-2"
              >
                展开查看完整回答
              </button>
            )}
          </div>
        ) : (
          <div className="flex items-center justify-center h-full text-sm text-cue-600/70">
            {isStreaming ? (
              <span className="streaming-cursor">正在生成...</span>
            ) : (
              '等待 AI 回答...'
            )}
          </div>
        )}
      </div>
    </div>
  );
}
