// 会话列表组件 - 全页面进出式设计
import { PanelHeader } from './workspace/PanelHeader';
import { useState, useRef, useEffect } from 'react';
import { Search, Trash2, Plus, MessageSquare, Download, ClipboardCheck } from 'lucide-react';
import { Session, getSessionMessages } from '../services/sessionManager';
import { ExportDialog } from './export/ExportDialog';
import { createLogger } from '../services/logger';

const log = createLogger('SessionList');

interface SessionListProps {
  sessions: Session[];
  currentSessionId: string | null;
  onSelectSession: (session: Session) => void;
  onNewSession: () => void;
  busy?: boolean;
  onDeleteSession: (sessionId: string) => void;
  onSearch: (keyword: string) => void;
  onBack: () => void;
  onReview?: (sessionId: string, sessionTitle: string) => void;
}

// 相对时间格式化函数
function formatRelativeTime(timestamp: number): string {
  const now = Date.now();
  const diff = now - timestamp;
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes}分钟前`;
  if (hours < 24) return `${hours}小时前`;
  if (days < 7) return `${days}天前`;
  return new Date(timestamp).toLocaleDateString('zh-CN');
}

export function SessionList({
  sessions,
  currentSessionId,
  onSelectSession,
  onNewSession,
  busy = false,
  onDeleteSession,
  onSearch,
  onBack,
  onReview,
}: SessionListProps) {
  const [searchKeyword, setSearchKeyword] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [exportSession, setExportSession] = useState<Session | null>(null);
  const [exportMessageCount, setExportMessageCount] = useState(0);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 组件卸载时清理定时器
  useEffect(() => {
    return () => {
      if (searchTimerRef.current) {
        clearTimeout(searchTimerRef.current);
      }
    };
  }, []);

  // 搜索框防抖逻辑
  const handleSearchChange = (value: string) => {
    setSearchKeyword(value);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      onSearch(value);
    }, 300);
  };

  // 删除确认
  const handleDelete = (sessionId: string) => {
    if (deletingId === sessionId) {
      // 二次点击确认删除
      onDeleteSession(sessionId);
      setDeletingId(null);
    } else {
      // 首次点击，进入确认状态
      setDeletingId(sessionId);
      // 3秒后自动取消确认状态
      setTimeout(() => {
        setDeletingId((prev) => (prev === sessionId ? null : prev));
      }, 3000);
    }
  };

  // 处理导出
  const handleExport = async (session: Session) => {
    try {
      const messages = await getSessionMessages(session.id);
      setExportSession(session);
      setExportMessageCount(messages.length);
    } catch (error) {
      log.error('加载会话消息失败:', error);
    }
  };

  // 关闭导出对话框
  const handleCloseExport = () => {
    setExportSession(null);
    setExportMessageCount(0);
  };

  return (
    <div className="panel-page">
      <PanelHeader title="会话历史" onBack={onBack} />

      {/* 搜索框 */}
      <div className="flex-shrink-0 p-3 border-b border-cue-200 bg-cue-100/30">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-cue-500" />
          <input
            type="text"
            value={searchKeyword}
            onChange={(e) => handleSearchChange(e.target.value)}
            aria-label="搜索会话"
            placeholder="搜索会话…"
            className="w-full pl-9 pr-3 py-2 bg-white/80 border border-cue-300 rounded-lg text-sm text-cue-900 placeholder:text-cue-400 focus:outline-none focus:border-cue-500 transition-colors"
          />
        </div>
      </div>

      {/* 会话列表 - 可滚动 */}
      <div className="panel-scroll flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
        {sessions.length === 0 ? (
          // 空状态提示
          <div className="flex flex-col items-center justify-center h-full text-cue-500">
            <MessageSquare className="w-12 h-12 mb-3 opacity-40" />
            <span className="text-sm">{searchKeyword ? '没有找到匹配的会话' : '暂无会话历史'}</span>
            <span className="text-xs mt-1 text-cue-400">{searchKeyword ? '试试其他关键词' : '开始新对话后，可以在这里继续练习。'}</span>
          </div>
        ) : (
          // 会话卡片列表
          sessions.map((session) => {
            const isActive = session.id === currentSessionId;
            const isDeleting = deletingId === session.id;
            
            return (
              <div key={session.id} className={`flex items-center gap-2 rounded-xl border p-2 ${isActive ? 'border-cue-300 bg-cue-100' : 'border-cue-200 bg-white'}`}>
                <button className="min-w-0 flex-1 rounded-lg p-1 text-left hover:bg-cue-50" onClick={() => onSelectSession(session)} disabled={busy}>
                  <strong className="block truncate text-sm font-semibold text-cue-900">{session.title || '新会话'}</strong>
                  <span className="mt-0.5 block text-xs text-cue-500">
                    {session.prompt_mode === 'interviewer' && '模拟面试 · '}{formatRelativeTime(session.updated_at)}
                  </span>
                  {session.preview && <span className="mt-1 block truncate text-xs text-cue-500">{session.preview}</span>}
                </button>
                {session.prompt_mode === 'interviewer' && onReview && (
                  <button className="input-tool" onClick={() => onReview(session.id, session.title || '会话')} title="查看复盘报告">
                    <ClipboardCheck size={15} />{session.overall_score != null && `${session.overall_score}分`}
                  </button>
                )}
                <button className="icon-action" onClick={() => handleExport(session)} title="导出会话"><Download /></button>
                <button className={`icon-action close-window ${isDeleting ? 'bg-red-100 text-red-700' : ''}`}
                  onClick={() => handleDelete(session.id)} title={isDeleting ? '再次点击确认删除' : '删除会话'} disabled={busy && isActive}>
                  <Trash2 />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* 底部新建会话按钮 */}
      <div className="flex-shrink-0 p-3 border-t border-cue-200 bg-cue-100/50">
        <button
          onClick={onNewSession}
          disabled={busy}
          className="w-full flex items-center justify-center gap-2 py-2.5 bg-cue-600 hover:bg-cue-700 disabled:opacity-50 text-white rounded-lg text-sm font-medium transition-colors duration-150 border border-cue-700"
        >
          <Plus className="w-4 h-4" />
          <span>新建会话</span>
        </button>
      </div>

      {/* 导出对话框 */}
      {exportSession && (
        <ExportDialog
          isOpen={!!exportSession}
          onClose={handleCloseExport}
          session={exportSession}
          messageCount={exportMessageCount}
        />
      )}
    </div>
  );
}

export default SessionList;
