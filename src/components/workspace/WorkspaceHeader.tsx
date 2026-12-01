import { useId } from 'react';
import {
  ChevronRight,
  Ellipsis,
  Minus,
  Monitor,
  PanelsTopLeft,
  Plus,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react';
import { NetworkStatusIndicator } from '../NetworkStatusIndicator';
import { WorkspaceBrand, workspaceViews, type WorkspaceView } from './WorkspaceNavigation';

export interface WorkspaceAction {
  label: string;
  icon: LucideIcon;
  run: () => void;
  pressed?: boolean;
  disabled?: boolean;
  narrowOnly?: boolean;
}

interface Props {
  view: WorkspaceView;
  desktop: boolean;
  busy: boolean;
  searchOpen: boolean;
  actions: WorkspaceAction[];
  onSearch: () => void;
  onNewSession: () => void;
  onMinimize: () => void;
  onClose: () => void;
}

export function WorkspaceHeader({
  view,
  desktop,
  busy,
  searchOpen,
  actions,
  onSearch,
  onNewSession,
  onMinimize,
  onClose,
}: Props) {
  const toolsId = useId();
  return (
    <header className="workspace-header" data-tauri-drag-region>
      <div className="workspace-path wide-only" data-tauri-drag-region>
        <PanelsTopLeft size={16} />
        <span>工作空间</span>
        <ChevronRight size={13} />
        <strong>{workspaceViews[view].label}</strong>
      </div>
      <div className="narrow-only" data-tauri-drag-region>
        <WorkspaceBrand />
      </div>
      <div className="header-actions">
        {desktop ? (
          <NetworkStatusIndicator />
        ) : (
          <span className="preview-label">
            <Monitor size={14} />
            浏览器预览
          </span>
        )}
        <span className="header-divider" />
        <button className="icon-action narrow-only" title="新建会话" disabled={busy} onClick={onNewSession}>
          <Plus />
        </button>
        {view === 'main' && (
          <button
            className="icon-action"
            title="搜索消息 (Ctrl+F)"
            aria-pressed={searchOpen}
            onClick={onSearch}
          >
            <Search />
          </button>
        )}
        <button
          className={`icon-action ${view === 'main' ? '' : 'narrow-only'}`}
          title="更多工具"
          popoverTarget={toolsId}
        >
          <Ellipsis />
        </button>
        <div id={toolsId} popover="auto" className="workspace-tools" role="group" aria-label="更多工具">
          {actions.map(({ label, icon: Icon, run, pressed, disabled, narrowOnly }) => (
            <button
              key={label}
              className={narrowOnly ? 'narrow-only' : undefined}
              popoverTarget={toolsId}
              popoverTargetAction="hide"
              aria-pressed={pressed}
              disabled={disabled}
              onClick={run}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
        {desktop && (
          <>
            <span className="header-divider" />
            <button className="icon-action" title="最小化到右侧" onClick={onMinimize}>
              <Minus />
            </button>
            <button className="icon-action close-window" title="关闭窗口" onClick={onClose}>
              <X />
            </button>
          </>
        )}
      </div>
    </header>
  );
}
