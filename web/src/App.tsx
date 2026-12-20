import { lazy, Suspense, useContext, useState, useLayoutEffect } from 'react';
import { AppConfigContext, useSiteConfig } from './appConfig';
import { viewerLink } from './workspace/client';
import type { PublicClient } from './core/api/client';
import { parseRoute, routePath, useAppRouter } from './routing/routes';
import type { SceneViewFactory } from './viewer/Viewer';
import './styles/tokens.css';
import './styles/design-platform.css';
import './styles/effects-typography.css';
import './styles/scrollbar.css';
import './styles/base.css';
import './theme/presets.css';
import './App.css';

/** 夹具里的链接（只在 `npm run dev:fixtures` 时显示在首页）。 */
export const FIXTURE_LINK = '/s/demo-lobby#share=fixture-share-token-0123456789abcdef';
export const FIXTURE_UNIVERSE_LINK =
  '/u/demo-street#share=fixture-universe-token-00112233445566778899';
export const FIXTURE_PREVIEW_LINK =
  '/preview#t=fixture-preview-token-aabbccddeeff00112233445566778899';
export const FIXTURE_MATERIALS_LINK =
  '/s/demo-materials#share=fixture-materials-token-13579bdf2468ace0';

export interface AppProps {
  /**
   * 按令牌建客户端；测试里换成夹具。组合页给出组合编号，
   * 客户端的每个请求都带 `?universe=<编号>`。
   */
  readonly createClient?: (share: string | null, universe?: string) => PublicClient;
  readonly createView?: SceneViewFactory;
  readonly showFixtureLink?: boolean;
}

const SceneRoute = lazy(() => import('./SceneRoute'));
const WorkspacePage = lazy(async () => ({
  default: (await import('./workspace/WorkspacePage')).WorkspacePage,
}));
const ConnectPage = lazy(async () => ({
  default: (await import('./auth/ConnectPage')).ConnectPage,
}));

const looks = [
  ['raw-scan', '原始扫描'],
  ['arch-realistic', '写实建筑'],
  ['voxel-blocks', '体素方块'],
  ['maquette', '白模沙盘'],
  ['blueprint', '工程蓝图'],
  ['night-neon', '夜景霓虹'],
  ['minimal-office', '空间专属样式'],
] as const;
const samples = import.meta.glob<string>('./assets/looks/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
});

// 粘贴跳转保留视图与镜头参数。助手和嵌入预览仍使用更严格的 viewerLink。
function homeLink(value: string) {
  const url = URL.parse(value, window.location.origin);
  if (!url) return null;
  const search = url.search;
  url.search = '';
  if (!viewerLink(url.href)) return null;
  return url.pathname + search + url.hash;
}

function Home({ showFixtureLink }: { readonly showFixtureLink: boolean }) {
  const { name, assistant } = useContext(AppConfigContext);
  const [invalid, setInvalid] = useState(false);
  const [lobby, fragment] = FIXTURE_LINK.split('#');
  const demoPath = showFixtureLink ? null : __DEV_DEMO_PATH__;
  return (
    <main className="home">
      <div className="home__shell">
        <header className="home__header">
          <h1>{name}</h1>
          <a href="/connect">连接 NyxID</a>
        </header>
        <section className="home__access" aria-label="打开空间">
          {demoPath && (
            <a className="home__link" href={demoPath}>
              打开演示前厅
            </a>
          )}
          <div>
            <h2>我的空间</h2>
            <a className={demoPath ? 'home__workspace' : 'home__link'} href="/workspace">
              打开在线工作台
            </a>
            {assistant && <p>Nyx 助手已启用</p>}
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const value = String(new FormData(event.currentTarget).get('link') ?? '').trim();
              const link = homeLink(value);
              if (link) window.location.assign(link);
              else setInvalid(true);
            }}
          >
            <label htmlFor="space-link">分享或预览链接</label>
            <div className="home__input">
              <input
                id="space-link"
                name="link"
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="/s/空间编号#share=…"
                aria-invalid={invalid}
                onChange={() => setInvalid(false)}
              />
              <button type="submit">打开</button>
            </div>
            {invalid && <p role="alert">请粘贴本站完整的空间、组合或草稿链接。</p>}
          </form>
          {showFixtureLink && (
            <nav className="home__links" aria-label="夹具">
              <h2>演示空间</h2>
              <a href={FIXTURE_LINK}>演示前厅</a>
              <a href={FIXTURE_UNIVERSE_LINK}>街角组合 · 前厅与花店</a>
              <a href={FIXTURE_PREVIEW_LINK}>草稿预览</a>
              <a href={FIXTURE_MATERIALS_LINK}>材质样板</a>
            </nav>
          )}
        </section>
        <section className="home__showcase" aria-labelledby="home-styles-title">
          <h2 id="home-styles-title">空间样式</h2>
          <div className="home__style-grid">
            {looks.map(([id, label]) => (
              <a
                key={id}
                className="home__style-card"
                href={
                  showFixtureLink
                    ? `${lobby}?look=${id}#${fragment}`
                    : `${demoPath ?? '/workspace'}?look=${id}`
                }
              >
                <img src={samples[`./assets/looks/${id}.webp`]} alt="" width="528" height="360" />
                {label}
              </a>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}

function Message({ title, text }: { readonly title: string; readonly text: string }) {
  return (
    <main className="home">
      <div className="home__card" role="alert">
        <h1>{title}</h1>
        <p>{text}</p>
        <a className="home__link" href={routePath({ kind: 'home' })}>
          回到首页
        </a>
      </div>
    </main>
  );
}

export function App({ showFixtureLink = import.meta.env.MODE === 'fixtures', ...props }: AppProps) {
  const { route } = useAppRouter();
  const config = useSiteConfig();
  useLayoutEffect(() => {
    document.title = config.name;
  }, [config.name, route.kind]);

  function page() {
    switch (route.kind) {
      case 'home':
        return <Home showFixtureLink={showFixtureLink} />;
      case 'connect':
        return <ConnectPage />;
      case 'workspace':
        return <WorkspacePage />;
      case 'space':
      case 'universe':
      case 'preview':
        return <SceneRoute route={route} {...props} />;
      case 'not_found':
        return <Message title="找不到这个页面" text={`地址 ${route.pathname} 不是有效的链接。`} />;
    }
  }

  return (
    <AppConfigContext.Provider value={config}>
      <Suspense
        fallback={
          <main className="home" role="status">
            正在打开页面…
          </main>
        }
      >
        {page()}
      </Suspense>
    </AppConfigContext.Provider>
  );
}
export { parseRoute };
