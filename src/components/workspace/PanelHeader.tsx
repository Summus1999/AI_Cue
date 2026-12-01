import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';

export function PanelHeader({
  title,
  onBack,
  children,
}: {
  title: string;
  onBack: () => void;
  children?: ReactNode;
}) {
  return (
    <header className="panel-header" data-tauri-drag-region>
      <button className="icon-action" title="返回工作台" onClick={onBack}>
        <ArrowLeft />
      </button>
      <h2 data-tauri-drag-region>{title}</h2>
      {children}
    </header>
  );
}
