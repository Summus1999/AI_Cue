// @vitest-environment jsdom
import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import App from '../../App';
import * as coordinator from '../../bootstrap/bootstrapCoordinator';
import { loadRuntimeConfigSnapshot } from '../../bootstrap/runtimeConfigSnapshot';
import * as config from '../../store/config';
import * as sessions from '../../services/sessionManager';
import { WorkspaceComposer } from './WorkspaceComposer';
import { WorkspaceWelcome } from './WorkspaceWelcome';

function enableDesktop() {
  vi.stubGlobal('isTauri', true);
  mockWindows('main');
  mockIPC(
    (command) =>
      command === 'check_network_health'
        ? { internetConnected: true, providerReachable: true, lastCheck: new Date().toISOString() }
        : null,
    { shouldMockEvents: true },
  );
}

afterEach(async () => {
  await act(async () => cleanup());
  clearMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('面试工作台', () => {
  it('练习题填入草稿并聚焦输入框，切换面板保留草稿，新会话清空草稿', async () => {
    render(<App />);
    const question = '如何用一分钟介绍我的经历和优势？';
    fireEvent.click(screen.getByRole('button', { name: new RegExp(question) }));
    const input = screen.getByRole('textbox', { name: '输入面试问题' }) as HTMLTextAreaElement;
    expect(input.value).toBe(question);
    expect(document.activeElement).toBe(input);

    const nav = within(screen.getByRole('navigation', { name: '工作区导航' }));
    fireEvent.click(nav.getByRole('button', { name: '会话历史' }));
    expect(await screen.findByRole('heading', { name: '会话历史' })).toBeTruthy();
    fireEvent.click(nav.getByRole('button', { name: '面试工作台' }));
    expect(input.value).toBe(question);
    fireEvent.click(nav.getByRole('button', { name: '新建会话' }));
    expect(input.value).toBe('');
    expect(screen.getByRole('heading', { name: '从一道问题开始' })).toBeTruthy();
  });

  it('面试官模式从面试背景开始', () => {
    const onSetup = vi.fn();
    render(<WorkspaceWelcome mode="interviewer" desktop onSetup={onSetup} onChoose={vi.fn()} />);
    expect(screen.queryByRole('heading', { name: '练习题' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '设置并开始' }));
    expect(onSetup).toHaveBeenCalledOnce();
  });

  it('读取面试背景时切页，迟到的配置不会在其他页面弹出表单', async () => {
    await act(async () => {
      render(<App />);
    });
    let finish!: (value: config.AppConfig) => void;
    vi.spyOn(config, 'loadConfig').mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: '填写面试背景' }));
    fireEvent.click(screen.getByRole('button', { name: '知识库' }));
    await act(async () => finish(config.DEFAULT_CONFIG));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: '知识库' })).toBeTruthy();
  });

  it('读取历史消息时新建会话，旧会话不会覆盖新工作台', async () => {
    enableDesktop();
    vi.spyOn(sessions, 'listSessions').mockResolvedValue([
      { id: 'old', title: '上一轮练习', created_at: 1, updated_at: 2 },
    ]);
    let finish!: (messages: sessions.SessionMessage[]) => void;
    const load = vi.spyOn(sessions, 'getSessionMessages').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => {
      render(<App />);
    });
    const nav = within(screen.getByRole('navigation'));
    fireEvent.click(nav.getByRole('button', { name: '会话历史' }));
    fireEvent.click(await screen.findByRole('button', { name: /上一轮练习/ }));
    expect(load).toHaveBeenCalledWith('old');
    fireEvent.click(nav.getByRole('button', { name: '新建会话' }));
    await act(async () =>
      finish([{ session_id: 'old', role: 'assistant', content: '旧回答', created_at: 1 }]),
    );
    expect(screen.queryByText('旧回答')).toBeNull();
    expect(screen.getByRole('heading', { name: '从一道问题开始' })).toBeTruthy();
  });

  it('启动期间新建会话会跳过历史恢复，但仍应用已保存的面试模式', async () => {
    enableDesktop();
    const snapshot = await loadRuntimeConfigSnapshot();
    let finish!: (result: Awaited<ReturnType<typeof coordinator.bootstrap>>) => void;
    vi.spyOn(coordinator, 'bootstrap').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const getMessages = vi.spyOn(sessions, 'getSessionMessages').mockResolvedValue([]);
    render(<App />);
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: '新建会话' }));
    await act(async () =>
      finish({
        snapshot: { ...snapshot, promptMode: 'interviewer' },
        lastSession: { id: 'previous', title: '上次会话', created_at: 1, updated_at: 2 },
      }),
    );
    expect(getMessages).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: '开始模拟面试' })).toBeTruthy();
  });

  it('仅普通回车发送，中文选词和 Shift+Enter 保留输入', () => {
    const onSend = vi.fn();
    const props = {
      inputRef: createRef<HTMLTextAreaElement>(),
      value: '自我介绍',
      mode: 'assistant' as const,
      desktop: true,
      recording: false,
      recordingTime: '',
      generating: false,
      ended: false,
      onChange: vi.fn(),
      onRecord: vi.fn(),
      onCapture: vi.fn(),
      onStop: vi.fn(),
      onSend,
    };
    const { rerender } = render(<WorkspaceComposer {...props} />);
    const input = screen.getByRole('textbox');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledOnce();

    rerender(<WorkspaceComposer {...props} generating />);
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(props.onStop).toHaveBeenCalledOnce();
    rerender(<WorkspaceComposer {...props} mode="interviewer" ended />);
    expect((input as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
