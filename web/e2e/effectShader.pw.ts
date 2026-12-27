import { expect, test } from '@playwright/test';

test('对数深度下仅接触面受遮蔽，历史逐点拒绝并限幅', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async (path) => {
    const fixture = (await import(path)) as typeof import('./fixtures/effectShader');
    return fixture.probeResolve();
  }, '/e2e/fixtures/effectShader.ts');
  expect(result.flat).toBe(128);
  expect(result.encodedDepth).toBe(Math.round((Math.log2(3) / 16) * 255));
  expect(result.corner).toBeLessThan(result.flat);
  expect(result.transparent).toBe(result.flat);
  expect(result.separated).toBe(result.flat);
  expect(result.sky).toBe(result.flat);
  expect(result.matched).toBeGreaterThan(result.flat);
  expect(result.partial).toBeGreaterThan(result.flat);
  expect(result.partial).toBeLessThan(result.matched);
  expect(result.jittered).toBe(result.matched);
  expect(result.clipped).toBeLessThanOrEqual(161);
  expect(result.occluded).toBe(result.flat);
  expect(result.staticEdge).toBeGreaterThan(result.flat);
  expect(result.staticEdge).toBeLessThanOrEqual(161);
  expect(result.movingEdge).toBe(result.flat);
  expect(result.movingSky).toBe(result.flat);
  expect(result.staticSkyEdge).toBeGreaterThan(result.flat);
  expect(result.clearSky).toBe(result.flat);
  expect(result.oldTransparent).toBe(result.flat);
  expect(result.outside).toBe(result.flat);
});
