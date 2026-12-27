import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { App } from '../App';
import { createPublicClient } from '../core/api/client';
import {
  PREVIEW_TOKEN,
  resetFixtureStore,
  SHARE_TOKEN,
  SPACE_ID,
  UNIVERSE_ID,
  UNIVERSE_SHARE_TOKEN,
} from '../fixtures';
import { fixtureFetch } from '../fixtures/server';
import { fakeViewFactory } from '../test/fakeView';
import type { SceneViewFactory } from '../viewer/Viewer';

it.each([
  ['空间', `/s/${SPACE_ID}#share=${SHARE_TOKEN}`],
  ['组合', `/u/${UNIVERSE_ID}#share=${UNIVERSE_SHARE_TOKEN}`],
  ['预览', `/preview#t=${PREVIEW_TOKEN}`],
])('%s的画质开关独立生效，保留镜头、内容和链接，回退时给出提示', async (_, url) => {
  resetFixtureStore();
  window.history.replaceState(null, '', url);
  const user = userEvent.setup();
  const scene = fakeViewFactory();
  const setRenderEffects = vi.fn();
  const createView = vi.fn<SceneViewFactory>((host, options) => ({
    ...scene.factory(host, options),
    setRenderEffects,
  }));
  const { container } = render(
    <App
      createView={createView}
      createClient={(share, universe) =>
        createPublicClient({ share, universe, fetch: fixtureFetch })
      }
    />,
  );
  await waitFor(() =>
    expect(container.querySelector('.viewer')).toHaveAttribute('data-ready', 'true'),
  );
  const viewer = scene.views[0]!;
  const content = viewer.last();
  const source = window.location.href;
  expect(setRenderEffects).toHaveBeenCalledWith({ taa: false, ao: false });
  const settings = screen.getByRole('button', { name: '显示设置' });
  await user.click(settings);
  const panel = within(screen.getByRole('region', { name: '显示设置' }));
  const taa = panel.getByRole('checkbox', { name: '时间抗锯齿' });
  const ao = panel.getByRole('checkbox', { name: '环境遮蔽' });
  expect(taa).not.toBeChecked();
  expect(ao).not.toBeChecked();
  taa.focus();
  await user.keyboard(' ');
  expect(setRenderEffects).toHaveBeenLastCalledWith({ taa: true, ao: false });
  await user.tab();
  expect(ao).toHaveFocus();
  await user.keyboard(' ');
  expect(setRenderEffects).toHaveBeenLastCalledWith({ taa: true, ao: true });
  await user.click(taa);
  expect(setRenderEffects).toHaveBeenLastCalledWith({ taa: false, ao: true });

  const fallback = createView.mock.calls[0]![1].onEffectsFallback!;
  const reason = '当前设备不支持画质增强，已恢复原画面。';
  act(() => fallback(reason));
  expect(panel.getByText(reason)).toBeVisible();
  await user.keyboard('{Escape}');
  expect(settings).toHaveFocus();
  expect(screen.queryByRole('checkbox', { name: '环境遮蔽' })).toBeNull();
  expect(within(settings.parentElement!).getByRole('status')).toHaveTextContent(reason);
  act(() => fallback(null));
  expect(screen.queryByText(reason)).toBeNull();
  await user.click(settings);
  expect(ao).toBeChecked();
  await user.click(ao);
  expect(setRenderEffects).toHaveBeenLastCalledWith({ taa: false, ao: false });
  expect(createView).toHaveBeenCalledTimes(1);
  expect(viewer.last()).toBe(content);
  expect(viewer.frameContent).not.toHaveBeenCalled();
  expect(window.location.href).toBe(source);
});
