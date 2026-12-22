import { describe, it, expect } from 'vitest';
import type { ConfigEnv } from 'vite';
import { devDemoPath } from './devDemo';

const dev: ConfigEnv = { command: 'serve', mode: 'development', isPreview: false };
const env = { METAVERSE_DEV_DEMO_SPACE: 'chronoai-lobby' };

describe('开发演示入口', () => {
  it('只在普通开发服务把合法空间编号转成站内路径', () => {
    expect(devDemoPath(dev, env)).toBe('/s/chronoai-lobby');
    for (const id of ['a-1', 'x'.repeat(64)]) {
      expect(devDemoPath(dev, { METAVERSE_DEV_DEMO_SPACE: id })).toBe('/s/' + id);
    }
  });
  it('预览、夹具、测试和构建不注入路径', () => {
    expect(devDemoPath({ ...dev, isPreview: true }, env)).toBeNull();
    expect(devDemoPath({ ...dev, command: 'build' }, env)).toBeNull();
    for (const mode of ['fixtures', 'test']) expect(devDemoPath({ ...dev, mode }, env)).toBeNull();
    expect(devDemoPath(dev, { ...env, VITEST: 'true' })).toBeNull();
    expect(devDemoPath(dev, { ...env, NODE_ENV: 'test' })).toBeNull();
  });
  it('未配置、非法编号、令牌和完整路径均不产生链接', () => {
    for (const id of [
      undefined,
      '',
      'ab',
      'x'.repeat(65),
      '-abc',
      'abc-',
      'ABC',
      'a_b',
      'a/b',
      'abc\n',
      'abc#share=secret',
      'abc?t=secret',
      '/s/abc',
      'https://example.com/s/abc',
    ]) {
      expect(devDemoPath(dev, { METAVERSE_DEV_DEMO_SPACE: id })).toBeNull();
    }
  });
});
