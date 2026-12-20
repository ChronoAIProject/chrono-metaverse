import { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react';
import { setDefaultAppearance } from './theme/appearance';

const layouts = ['workspace', 'gallery', 'focus', 'corporate', 'observatory'] as const;
const themes = ['nyx', 'cma', 'chronoai', 'holo', 'matrix', 'light'] as const;

export interface AppConfig {
  readonly name: string;
  readonly permissionNamespace: 'metaverse';
  readonly layout: (typeof layouts)[number];
  readonly theme: (typeof themes)[number];
  readonly assistant: boolean;
}

export function parseAppConfig(value: unknown): AppConfig | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const { name, permissionNamespace, assistant } = record;
  const layout = layouts.find((key) => key === record.layout);
  const theme = themes.find((key) => key === record.theme);
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    [...name.trim()].length > 80 ||
    /\p{Cc}/u.test(name) ||
    permissionNamespace !== 'metaverse' ||
    !layout ||
    !theme ||
    typeof assistant !== 'boolean'
  )
    return null;
  return { name: name.trim(), permissionNamespace, layout, theme, assistant };
}

function defaults(): AppConfig {
  const config = parseAppConfig({ ...(__APP_DEFAULTS__ as object), assistant: false });
  if (!config) throw new Error('app.config.json 的配置无效');
  return config;
}

export const defaultConfig = defaults();
export const AppConfigContext = createContext(defaultConfig);

export function useSiteConfig() {
  const [config, setConfig] = useState(defaultConfig);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 5000);
    void fetch('/api/app', { cache: 'no-store', credentials: 'omit', signal })
      .then(async (response) => (response.ok ? parseAppConfig(await response.json()) : null))
      .then((result) => {
        if (!signal.aborted && result) setConfig(result);
      })
      .catch(() => {
        // 保留本地外观和关闭的助手。分享、预览和工作台独立加载。
      })
      .finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = config.theme;
    root.dataset.layout = config.layout;
    setDefaultAppearance(config.theme === 'light' ? 'light' : 'dark');
    return () => {
      delete root.dataset.theme;
      delete root.dataset.layout;
      setDefaultAppearance('dark');
    };
  }, [config.layout, config.theme]);
  return config;
}

export function useSpaceTitle(label: string | undefined) {
  const { name } = useContext(AppConfigContext);
  useEffect(() => {
    if (label) document.title = `${label} · ${name}`;
  }, [label, name]);
}
