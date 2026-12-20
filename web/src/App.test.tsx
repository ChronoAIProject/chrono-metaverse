import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultConfig, parseAppConfig } from './appConfig';
import {
  App,
  FIXTURE_LINK,
  FIXTURE_MATERIALS_LINK,
  FIXTURE_PREVIEW_LINK,
  FIXTURE_UNIVERSE_LINK,
} from './App';
import { createPublicClient } from './core/api/client';
import type { Visual } from './core/visuals';
import { fixtureFetch } from './fixtures/server';
import { fakeViewFactory } from './test/fakeView';
import { Viewer } from './viewer/Viewer';

const createClient = (share: string | null, universe?: string) =>
  createPublicClient({ share, universe, fetch: fixtureFetch });

function lastVisuals(view: { visuals: (readonly Visual[])[] }): readonly Visual[] {
  return view.visuals[view.visuals.length - 1] ?? [];
}

function 显示控件() {
  const button = screen.getByRole('button', { name: '显示设置' });
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
  return screen;
}

function visit(url: string) {
  window.history.replaceState(null, '', url);
}

afterEach(() => {
  vi.unstubAllGlobals();
  visit('/');
});

describe('应用外壳', () => {
  it('首页在夹具模式下给出演示空间的链接', () => {
    visit('/');
    render(<App createClient={createClient} showFixtureLink />);
    expect(screen.getByRole('heading', { name: defaultConfig.name })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /演示前厅/ })).toHaveAttribute('href', FIXTURE_LINK);
  });

  it('未知路径给出中文提示', () => {
    visit('/nope/x/y');
    render(<App createClient={createClient} />);
    expect(screen.getByRole('alert')).toHaveTextContent('找不到这个页面');
  });

  it('首页也给出组合和预览的夹具链接', () => {
    visit('/');
    render(<App createClient={createClient} showFixtureLink />);
    expect(screen.getByRole('link', { name: /组合/ })).toHaveAttribute(
      'href',
      FIXTURE_UNIVERSE_LINK,
    );
    expect(screen.getByRole('link', { name: /草稿预览/ })).toHaveAttribute(
      'href',
      FIXTURE_PREVIEW_LINK,
    );
    expect(screen.getByRole('link', { name: /材质样板/ })).toHaveAttribute(
      'href',
      FIXTURE_MATERIALS_LINK,
    );
  });

  it('现在模式：营业状态、桌位高亮、客流热力、前台的花束都交给场景', async () => {
    const { factory, views } = fakeViewFactory();
    visit(FIXTURE_LINK);
    render(<App createClient={createClient} createView={factory} />);
    await screen.findByRole('heading', { name: '演示前厅' });
    await waitFor(() => {
      const visuals = lastVisuals(views[0]!);
      expect(visuals.some((v) => v.kind === 'label' && v.text === '营业中')).toBe(true);
      expect(
        visuals.some(
          (v) =>
            v.kind === 'highlight' && v.anchor.anchorId === 'table-01' && v.text === '有人 3 位',
        ),
      ).toBe(true);
      expect(visuals.some((v) => v.kind === 'heat')).toBe(true);
      expect(visuals.some((v) => v.kind === 'spawn' && v.anchor.anchorId === 'counter-01')).toBe(
        true,
      );
    });
  });

  it('组合页：成员按摆放放进同一场景，连接和正在路上的送花交给场景', async () => {
    const { factory, views } = fakeViewFactory();
    visit(FIXTURE_UNIVERSE_LINK);
    render(<App createClient={createClient} createView={factory} />);
    expect(await screen.findByRole('heading', { name: '街角' })).toBeInTheDocument();
    await waitFor(() => expect(views[0]?.last().members.length).toBe(2));
    const content = views[0]!.last();
    const florist = content.members.find((m) => m.spaceId === 'demo-street/demo-florist')!;
    expect(florist.placement).toEqual({ offset: [120, 0, 240], rotation: 180 });
    expect(florist.name).toBe('街角花店');
    expect(content.links).toHaveLength(1);
    expect(screen.getByText(/版本 #2/, { selector: '.space__version' })).toBeInTheDocument();
    await waitFor(() => {
      const path = lastVisuals(views[0]!).find((v) => v.kind === 'path');
      expect(path).toMatchObject({ correlationId: 'demo-florist:live', progress: null });
    });
    // 提交标记来自两个空间。
    expect(screen.getByRole('button', { name: /跳到提交 街角花店 #2/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /跳到提交 演示前厅 #4/ })).toBeInTheDocument();
  });

  it('组合页：跳到花店加入之前，只剩前厅', async () => {
    const { factory, views } = fakeViewFactory();
    visit(FIXTURE_UNIVERSE_LINK);
    render(<App createClient={createClient} createView={factory} />);
    await screen.findByRole('heading', { name: '街角' });
    await userEvent.click(await screen.findByRole('button', { name: /跳到提交 演示前厅 #3/ }));
    await waitFor(() =>
      expect(screen.getByText(/版本 #1/, { selector: '.space__version' })).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(views[0]!.last().members.map((m) => m.spaceId)).toEqual(['demo-street/demo-lobby']),
    );
  });

  it('组合页：令牌不对时统一提示链接无效', async () => {
    visit('/u/demo-street#share=wrong');
    render(<App createClient={createClient} createView={fakeViewFactory().factory} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('链接无效，或者空间不存在');
  });

  it('预览页：标明草稿预览，草稿里的物件和区块交给场景', async () => {
    const { factory, views } = fakeViewFactory();
    visit(FIXTURE_PREVIEW_LINK);
    render(<App createClient={createClient} createView={factory} />);
    expect(await screen.findByText('草稿预览')).toBeInTheDocument();
    expect(await screen.findByText(/基于版本 #4/)).toBeInTheDocument();
    await waitFor(() => expect(views[0]?.contents.length).toBeGreaterThan(0));
    const member = views[0]!.last().members[0]!;
    expect(member.view.entities.some((e) => e.entityId === 'bench-draft')).toBe(true);
    expect(member.view.voxels.chunks.length).toBeGreaterThan(0);
    expect(screen.queryByRole('group', { name: '时间轴' })).toBeNull();
  });

  it('预览页：没有令牌或令牌无效都给出提示', async () => {
    visit('/preview');
    const { unmount } = render(<App createClient={createClient} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('没有预览令牌');
    unmount();
    visit('/preview#t=wrong');
    render(<App createClient={createClient} createView={fakeViewFactory().factory} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('预览链接无效或已过期');
  });

  it('材质样板：平铺、着色方式、法线和粗糙度贴图交给场景，引用的贴图都能下载', async () => {
    const { factory, views } = fakeViewFactory();
    visit(FIXTURE_MATERIALS_LINK);
    render(<App createClient={createClient} createView={factory} />);
    expect(await screen.findByRole('heading', { name: '材质样板' })).toBeInTheDocument();
    await waitFor(() => expect(views[0]?.contents.length).toBeGreaterThan(0));
    const { entities } = views[0]!.last().members[0]!.view;
    const byId = new Map(entities.map((e) => [e.entityId, e]));
    expect(byId.get('floor')?.shape?.material).toMatchObject({
      tile: [1, 1],
      shading: 'albedo',
      uv: 'planar',
    });
    expect(byId.get('wall-stretched')?.shape?.material).not.toHaveProperty('tile');
    expect(byId.get('crate-baked')?.material).toBeUndefined();
    expect(byId.get('crate-albedo')?.material).toEqual({ shading: 'albedo' });
    // 贴图、法线、粗糙度贴图和模型都能经公开接口下载
    const hashes = new Set<string>();
    for (const entity of entities) {
      const material = entity.shape?.material as Record<string, unknown> | undefined;
      for (const key of ['texture', 'normalMap', 'roughnessMap']) {
        if (typeof material?.[key] === 'string') hashes.add(material[key] as string);
      }
      if (entity.assetHash) hashes.add(entity.assetHash);
    }
    expect(hashes.size).toBe(7);
    const client = createClient('fixture-materials-token-13579bdf2468ace0');
    for (const hash of hashes) {
      expect((await client.asset(hash)).byteLength).toBeGreaterThan(0);
    }
  });

  it('打开夹具空间：加载场景，切换三种视图，剖切传给场景', async () => {
    const { factory, views } = fakeViewFactory();
    visit(FIXTURE_LINK);
    render(<App createClient={createClient} createView={factory} />);
    expect(await screen.findByRole('heading', { name: '演示前厅' })).toBeInTheDocument();
    await waitFor(() => expect(views[0]?.contents.length).toBeGreaterThan(0));
    const view = views[0]!;
    const last = () => view.last();
    const member = () => last().members[0]!;
    expect(last().mode).toBe('optimized');
    expect(member().view.entities.some((e) => e.entityId === 'kiosk-01')).toBe(false);
    // 默认只切掉天花板：夹具的墙高 2.8 米
    expect(view.cutaway).toBeCloseTo(2.75);
    expect(screen.getByText(/版本 #4/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '优化 + 扩展' }));
    await waitFor(() => expect(last().mode).toBe('extended'));
    expect(member().view.entities.some((e) => e.entityId === 'kiosk-01')).toBe(true);
    expect(screen.getByText('虚拟区')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '原始' }));
    await waitFor(() => expect(last().mode).toBe('raw'));
    expect(member().scan).toBeInstanceOf(ArrayBuffer);
    expect(member().scanTransform).toHaveLength(16);
    // 原始视图按扫描天花板定默认剖切（假场景报告 2.65 米，再低 5 厘米），切回优化视图又按墙顶
    await waitFor(() => expect(view.cutaway).toBeCloseTo(2.6));
    await userEvent.click(screen.getByRole('button', { name: '优化' }));
    await waitFor(() => expect(view.cutaway).toBeCloseTo(2.75));
    // 拖过滑块就按用户的，换视图也不变
    fireEvent.change(显示控件().getByRole('slider', { name: '剖切高度' }), {
      target: { value: '1.5' },
    });
    await waitFor(() => expect(view.cutaway).toBeCloseTo(1.5));
    await userEvent.click(screen.getByRole('button', { name: '原始' }));
    await waitFor(() => expect(last().mode).toBe('raw'));
    expect(view.cutaway).toBeCloseTo(1.5);

    await userEvent.click(显示控件().getByRole('checkbox', { name: '剖切' }));
    await waitFor(() => expect(view.cutaway).toBeNull());
  });

  it('形状 / 方块：重建层两种内容都有时出现，选择记在查询参数里，# 后面的令牌不受影响', async () => {
    const { factory, views } = fakeViewFactory();
    visit(FIXTURE_LINK);
    render(<App createClient={createClient} createView={factory} />);
    await userEvent.click(await screen.findByRole('button', { name: '显示设置' }));
    const group = await 显示控件().findByRole('group', { name: '重建层画法' });
    const member = () => views[0]!.last().members[0]!;
    await waitFor(() => expect(member().view.style).toBe('shapes'));
    expect(member().view.voxels.chunks.every((c) => c.layer === 'ext')).toBe(true);
    expect(显示控件().getByRole('button', { name: '形状' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await userEvent.click(显示控件().getByRole('button', { name: '方块' }));
    await waitFor(() => expect(member().view.style).toBe('blocks'));
    expect(member().view.entities).toEqual([]);
    expect(member().view.voxels.chunks.some((c) => c.layer === 'rebuilt')).toBe(true);
    expect(window.location.search).toBe('?style=blocks');
    expect(window.location.pathname).toBe('/s/demo-lobby');
    expect(window.location.hash).toBe('#share=fixture-share-token-0123456789abcdef');

    // 原始视图只画扫描：切换禁用。
    await userEvent.click(screen.getByRole('button', { name: '原始' }));
    expect(显示控件().getByRole('button', { name: '方块' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: '优化' }));

    await userEvent.click(显示控件().getByRole('button', { name: '形状' }));
    await waitFor(() => expect(member().view.style).toBe('shapes'));
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#share=fixture-share-token-0123456789abcdef');
    expect(group).toBeInTheDocument();

    // 重建之前（版本 #1）重建层什么都没有：不显示切换。
    await userEvent.click(screen.getByRole('button', { name: /跳到提交 #1/ }));
    await waitFor(() =>
      expect(screen.getByText(/版本 #1/, { selector: '.space__version' })).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: '重建层画法' })).not.toBeInTheDocument(),
    );
  });

  it('打开带 ?style=blocks 的链接：直接用方块画法，分享令牌照样读到', async () => {
    const { factory, views } = fakeViewFactory();
    visit('/s/demo-lobby?style=blocks#share=fixture-share-token-0123456789abcdef');
    render(<App createClient={createClient} createView={factory} />);
    expect(await screen.findByRole('heading', { name: '演示前厅' })).toBeInTheDocument();
    await waitFor(() => expect(views[0]?.last().members[0]?.view.style).toBe('blocks'));
    expect(显示控件().getByRole('button', { name: '方块' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('打开带 ?view=raw 的链接：直接进原始视图；切换视图时更新地址，# 后面的令牌不受影响', async () => {
    const { factory, views } = fakeViewFactory();
    visit('/s/demo-lobby?view=raw#share=fixture-share-token-0123456789abcdef');
    render(<App createClient={createClient} createView={factory} />);
    expect(await screen.findByRole('heading', { name: '演示前厅' })).toBeInTheDocument();
    await waitFor(() => expect(views[0]?.last().mode).toBe('raw'));
    // 第一次交给场景的就是原始视图（不先画一遍优化视图）。
    expect(views[0]!.contents.every((content) => content.mode === 'raw')).toBe(true);
    expect(screen.getByRole('button', { name: '原始' })).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByRole('button', { name: '优化 + 扩展' }));
    await waitFor(() => expect(views[0]!.last().mode).toBe('extended'));
    expect(window.location.pathname).toBe('/s/demo-lobby');
    expect(window.location.search).toBe('?view=extended');
    expect(window.location.hash).toBe('#share=fixture-share-token-0123456789abcdef');

    // 和画法参数互不影响；切回默认的优化视图时地址里不写 view。
    await userEvent.click(显示控件().getByRole('button', { name: '方块' }));
    expect(window.location.search).toBe('?view=extended&style=blocks');
    await userEvent.click(screen.getByRole('button', { name: '优化' }));
    await waitFor(() => expect(views[0]!.last().mode).toBe('optimized'));
    expect(window.location.search).toBe('?style=blocks');
    expect(window.location.hash).toBe('#share=fixture-share-token-0123456789abcdef');
  });

  it('?view= 的值不认识时用默认视图；组合页和预览页同样适用', async () => {
    const space = fakeViewFactory();
    visit('/s/demo-lobby?view=nope#share=fixture-share-token-0123456789abcdef');
    const { unmount } = render(<App createClient={createClient} createView={space.factory} />);
    await waitFor(() => expect(space.views[0]?.last().mode).toBe('optimized'));
    unmount();

    const universe = fakeViewFactory();
    visit('/u/demo-street?view=extended#share=fixture-universe-token-00112233445566778899');
    const second = render(<App createClient={createClient} createView={universe.factory} />);
    await waitFor(() => expect(universe.views[0]?.last().mode).toBe('extended'));
    second.unmount();

    // 预览页默认是优化 + 扩展；切到优化时写出来，切回默认时去掉。
    const preview = fakeViewFactory();
    visit('/preview?view=raw#t=fixture-preview-token-aabbccddeeff00112233445566778899');
    render(<App createClient={createClient} createView={preview.factory} />);
    await waitFor(() => expect(preview.views[0]?.last().mode).toBe('raw'));
    await userEvent.click(screen.getByRole('button', { name: '优化' }));
    await waitFor(() => expect(preview.views[0]!.last().mode).toBe('optimized'));
    expect(window.location.search).toBe('?view=optimized');
    await userEvent.click(screen.getByRole('button', { name: '优化 + 扩展' }));
    await waitFor(() => expect(preview.views[0]!.last().mode).toBe('extended'));
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#t=fixture-preview-token-aabbccddeeff00112233445566778899');
  });

  it('更多标签：开关传给场景', async () => {
    const { factory, views } = fakeViewFactory();
    visit(FIXTURE_LINK);
    render(<App createClient={createClient} createView={factory} />);
    const toggle = await screen.findByRole('checkbox', { name: '更多标签' });
    expect(views[0]!.moreLabels).toBe(false);
    await userEvent.click(toggle);
    await waitFor(() => expect(views[0]!.moreLabels).toBe(true));
    await userEvent.click(screen.getByRole('button', { name: '回到全景' }));
    expect(views[0]!.frameContent).toHaveBeenCalled();
    await userEvent.click(toggle);
    await waitFor(() => expect(views[0]!.moreLabels).toBe(false));
  });

  it('跳到第一次提交：优化视图为空并提示', async () => {
    const { factory, views } = fakeViewFactory();
    visit(FIXTURE_LINK);
    render(<App createClient={createClient} createView={factory} />);
    await screen.findByRole('heading', { name: '演示前厅' });
    await userEvent.click(await screen.findByRole('button', { name: /跳到提交 #1/ }));
    await waitFor(() =>
      expect(screen.getByText(/版本 #1/, { selector: '.space__version' })).toBeInTheDocument(),
    );
    await waitFor(() => {
      const view = views[0]!;
      expect(view.last().members[0]!.view.entities).toEqual([]);
    });
    expect(await screen.findByText(/还没有优化模型/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '现在' })).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(screen.getByRole('button', { name: '现在' }));
    await waitFor(() => expect(screen.getByText(/版本 #4/)).toBeInTheDocument());
  });

  it('没有分享令牌时提示链接不完整', async () => {
    visit('/s/demo-lobby');
    render(<App createClient={createClient} createView={fakeViewFactory().factory} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('分享令牌');
  });

  it('空间不存在和令牌不对的提示完全一样（不暴露空间是否存在）', async () => {
    visit('/s/no-such-space#share=fixture-share-token-0123456789abcdef');
    const { unmount } = render(
      <App createClient={createClient} createView={fakeViewFactory().factory} />,
    );
    const missing = (await screen.findByRole('alert')).textContent;
    unmount();
    visit('/s/demo-lobby#share=wrong-token');
    render(<App createClient={createClient} createView={fakeViewFactory().factory} />);
    expect((await screen.findByRole('alert')).textContent).toBe(missing);
    expect(missing).toContain('链接无效，或者空间不存在');
    // 404 不给"重试"。
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
  });
});

describe('公开配置', () => {
  const remote = {
    ...defaultConfig,
    name: '城市展厅',
    theme: 'light',
    layout: 'gallery',
    assistant: true,
  };
  it.each([
    { assistant: 'false' },
    { assistant: undefined },
    { theme: 'unknown' },
    { layout: 'other' },
    { name: '空\n间' },
    { name: ' ' },
    { name: '中'.repeat(81) },
    { permissionNamespace: 'portal' },
  ])('拒绝无效配置 %o', (change) => {
    expect(parseAppConfig({ ...remote, ...change })).toBeNull();
  });

  it('根据服务端开关显示助手，尊重浏览器明暗偏好', async () => {
    localStorage.setItem('metaverse:appearance', 'dark');
    const request = vi.fn(async () => Response.json(remote));
    vi.stubGlobal('fetch', request);
    render(<App />);
    expect(await screen.findByRole('heading', { name: remote.name })).toBeVisible();
    expect(request).toHaveBeenCalledWith(
      '/api/app',
      expect.objectContaining({ credentials: 'omit', cache: 'no-store' }),
    );
    expect(document.title).toEqual(remote.name);
    expect(document.documentElement.dataset).toMatchObject({ layout: 'gallery', theme: 'light' });
    expect(document.body).toHaveAttribute('data-ds-dark-theme');
    expect(screen.getByText(/Nyx 助手/)).toBeVisible();
  });

  it.each([503, 200])('配置失败时分享页仍加载并保留令牌（%i）', async (status) => {
    vi.stubGlobal('fetch', async () => Response.json({ ...remote, theme: 'bad' }, { status }));
    visit(FIXTURE_LINK);
    const { factory, views } = fakeViewFactory();
    render(<App createClient={createClient} createView={factory} />);
    await screen.findByRole('heading', { name: '演示前厅' });
    await waitFor(() => expect(views[0]?.contents.length).toBeGreaterThan(0));
    expect(document.title).toBe(`演示前厅 · ${defaultConfig.name}`);
    expect(location.hash).toBe('#share=fixture-share-token-0123456789abcdef');
  });

  it('不等配置即可访问分享页，配置迟到不会重建查看器或重取空间', async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const { factory, views } = fakeViewFactory();
    const makeClient = vi.fn(createClient);
    visit(FIXTURE_LINK);
    render(<App createClient={makeClient} createView={factory} />);
    await waitFor(() => expect(views[0]?.contents.length).toBeGreaterThan(0));
    await act(async () => finish(Response.json(remote)));
    expect(document.title).toBe(`演示前厅 · ${remote.name}`);
    expect(views).toHaveLength(1);
    expect(makeClient).toHaveBeenCalledOnce();
    expect(views[0]?.dispose).not.toHaveBeenCalled();
  });
});

describe('查看器外壳', () => {
  it('WebGL 不可用时给出提示，不抛错', () => {
    render(
      <Viewer
        content={null}
        cutaway={null}
        createView={() => {
          throw new Error('WebGL unavailable');
        }}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('无法显示三维场景');
  });

  it('卸载时释放场景', async () => {
    const { factory, views } = fakeViewFactory();
    const { unmount } = render(<Viewer content={null} cutaway={1} createView={factory} />);
    await act(async () => undefined);
    unmount();
    expect(views[0]!.dispose).toHaveBeenCalled();
  });
});

it('开发演示入口与全部样式直达公开空间，保留工作台入口', () => {
  vi.stubGlobal('__DEV_DEMO_PATH__', '/s/chronoai-lobby');
  const { container } = render(<App />);
  expect(screen.getByRole('link', { name: '打开演示前厅' })).toHaveAttribute(
    'href',
    '/s/chronoai-lobby',
  );
  expect(screen.getByRole('link', { name: '打开在线工作台' })).toHaveAttribute(
    'href',
    '/workspace',
  );
  const links = [...container.querySelectorAll<HTMLAnchorElement>('.home__style-card')];
  expect(links.map((a) => a.getAttribute('href'))).toEqual(
    [
      'raw-scan',
      'arch-realistic',
      'voxel-blocks',
      'maquette',
      'blueprint',
      'night-neon',
      'minimal-office',
    ].map((id) => '/s/chronoai-lobby?look=' + id),
  );
});

it.each([true, false])('首页样式卡片分别链接到对应命名样式（夹具：`%s`）', (showFixtureLink) => {
  window.history.replaceState(null, '', '/');
  if (showFixtureLink) vi.stubGlobal('__DEV_DEMO_PATH__', '/s/chronoai-lobby');
  const { container } = render(<App showFixtureLink={showFixtureLink} />);
  expect(screen.queryByRole('link', { name: '打开演示前厅' })).toBeNull();
  const links = [...container.querySelectorAll<HTMLAnchorElement>('.home__style-card')];
  for (const link of links) {
    const url = new URL(link.href);
    expect(url.pathname + url.hash).toBe(showFixtureLink ? FIXTURE_LINK : '/workspace');
  }
  expect(links.map((link) => new URL(link.href).searchParams.get('look'))).toEqual([
    'raw-scan',
    'arch-realistic',
    'voxel-blocks',
    'maquette',
    'blueprint',
    'night-neon',
    'minimal-office',
  ]);
});
