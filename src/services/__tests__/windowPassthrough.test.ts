// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { Window } from '@tauri-apps/api/window';
import { setPassthrough } from '../windowManager';

afterEach(async () => {
  await setPassthrough(false);
  Reflect.deleteProperty(document, 'elementFromPoint');
  clearMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('穿透模式按屏幕缩放命中菜单按钮，移动到空白处恢复穿透', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('devicePixelRatio', 2);
  mockWindows('main');
  mockIPC(command => {
    if (command === 'plugin:window|outer_position') return { x: -800, y: 100 };
    if (command === 'plugin:window|cursor_position') return { x: -600, y: 400 };
  });
  const setIgnore = vi.spyOn(Window.prototype, 'setIgnoreCursorEvents').mockResolvedValue();
  const button = document.createElement('button');
  const icon = button.appendChild(document.createElement('span'));
  // jsdom 不做布局，提供指针下的最内层元素，保留组件真实的祖先命中逻辑。
  const hit = vi.fn<Document['elementFromPoint']>().mockReturnValue(icon);
  Object.defineProperty(document, 'elementFromPoint', { value: hit, configurable: true });

  await setPassthrough(true);
  await vi.advanceTimersByTimeAsync(50);
  expect(hit).toHaveBeenCalledWith(100, 150);
  expect(setIgnore.mock.calls).toEqual([[true], [false]]);

  hit.mockReturnValue(document.body);
  await vi.advanceTimersByTimeAsync(100);
  expect(setIgnore.mock.calls).toEqual([[true], [false], [true]]);
});
