import { AudioLines, BookOpen, Brain, History, Keyboard, MessagesSquare, Plus, Settings } from 'lucide-react';

export const workspaceViews = {
  main: { label: '面试工作台', shortLabel: '工作台', icon: MessagesSquare },
  sessions: { label: '会话历史', shortLabel: '会话历史', icon: History },
  knowledge: { label: '知识库', shortLabel: '知识库', icon: BookOpen },
  memory: { label: '个人记忆', shortLabel: '个人记忆', icon: Brain },
  shortcuts: { label: '快捷键设置', shortLabel: '快捷键', icon: Keyboard },
  settings: { label: '设置', shortLabel: '设置', icon: Settings },
};

export type WorkspaceView = keyof typeof workspaceViews;

export function WorkspaceBrand() {
  return (
    <span className="workspace-brand" data-tauri-drag-region>
      <span className="brand-mark" aria-hidden="true">
        <AudioLines size={22} />
      </span>
      AI Cue
    </span>
  );
}

interface Props {
  view: WorkspaceView;
  onNavigate: (view: WorkspaceView) => void;
  onNewSession: () => void;
  busy: boolean;
}

export function WorkspaceNavigation({ view, onNavigate, onNewSession, busy }: Props) {
  function link(key: WorkspaceView) {
    const { label, shortLabel, icon: Icon } = workspaceViews[key];
    return (
      <button
        key={key}
        className="nav-link"
        aria-label={label}
        aria-current={view === key ? 'page' : undefined}
        onClick={() => onNavigate(key)}
      >
        <Icon size={17} aria-hidden="true" />
        <span className="wide-only">{label}</span>
        <span className="narrow-only">{shortLabel}</span>
      </button>
    );
  }

  return (
    <nav className="workspace-nav" aria-label="工作区导航">
      <div className="nav-heading wide-only" data-tauri-drag-region>
        <WorkspaceBrand />
      </div>
      <button className="new-session wide-only" onClick={onNewSession} disabled={busy}>
        <Plus size={17} /> 新建会话
      </button>
      <div className="nav-section wide-only">工作空间</div>
      <div className="nav-pages">
        {link('main')}
        {link('sessions')}
        {link('knowledge')}
        {link('memory')}
      </div>
      <div className="nav-footer wide-only">
        {link('shortcuts')}
        {link('settings')}
      </div>
    </nav>
  );
}
