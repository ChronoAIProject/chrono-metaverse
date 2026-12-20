import { defineConfig } from '@playwright/test';
import base from './playwright.config';

// 使用已启动的本机开发服务，避免由夹具代答。
export default defineConfig({
  ...base,
  webServer: undefined,
  testMatch: '**/lobby.live.ts',
  timeout: 180_000,
  use: {
    ...base.use,
    baseURL: `http://127.0.0.1:${Number(process.env.METAVERSE_WEB_PORT ?? '5173')}`,
  },
});
