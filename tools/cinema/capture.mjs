// 从仓库根目录运行 node tools/cinema/capture.mjs before [空间编号...]
// 上线后以 after 重放相同的手势，保留两组实测结果。对比扩展视图用 before-extended 和 after-extended。
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cpus } from 'node:os';
const { chromium } = createRequire(new URL('../../web/package.json', import.meta.url))(
  '@playwright/test',
);
const [phase = 'before', ...only] = process.argv.slice(2);
if (!/^[a-z0-9-]+$/.test(phase)) throw Error('阶段名无效');
const ids = [
  'chronoai-office',
  'flower-town',
  'marina-bay',
  'chronoai-lobby',
  'marina-bay-office',
  'street-corner',
];
const base = 'https://chrono-metaverse-chronoai.apps.nyxid.ai';
const query = phase.endsWith('-extended') ? '?view=extended' : '';
const target = fileURLToPath(
  new URL('../../desktop/dist/cinema/web/' + phase + '/', import.meta.url),
);
await mkdir(target, { recursive: true });
const touch = phase.endsWith('-mobile');
const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--enable-gpu', '--use-angle=metal'],
});

// 使用 Three 的观察入口记下渲染到页面主画布的帧，排除反射贴图等离屏渲染。
function measure() {
  const tools = (window.__THREE_DEVTOOLS__ = new EventTarget());
  const frames = [];
  let current;
  tools.addEventListener('observe', ({ detail: renderer }) => {
    if (!renderer.isWebGLRenderer) return;
    const original = renderer.render;
    renderer.render = function (scene, camera) {
      if (
        !this.getRenderTarget() &&
        camera.isPerspectiveCamera &&
        this.domElement.closest('.viewer')
      ) {
        current = { camera, renderer };
        if (window.recordFrames) frames.push(performance.now());
      }
      return original.call(this, scene, camera);
    };
  });
  window.frameInfo = () => {
    const host = document.querySelector('.viewer');
    const gl = host.querySelector('canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const camera = current?.camera;
    return {
      data: { ...host.dataset },
      width: gl.drawingBufferWidth,
      height: gl.drawingBufferHeight,
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      position: camera?.position.toArray(),
      direction: camera?.getWorldDirection(camera.position.clone()).toArray(),
      fov: camera?.fov,
      frames: [...frames],
    };
  };
}

async function capture(id) {
  const page = await browser.newPage({
    viewport,
    isMobile: touch,
    hasTouch: touch,
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    colorScheme: 'dark',
  });
  const output = target + id;
  const readings = {
    id,
    phase,
    url: base + '/s/' + id + query,
    utc: new Date().toISOString(),
    browser: browser.version(),
    device: cpus()[0]?.model,
    viewport,
    versions: {},
    cdn: 0,
    origin: 0,
    errors: [],
    shots: [],
  };
  const write = async () => writeFile(output + '.json', JSON.stringify(readings, null, 2));
  await page.addInitScript(measure);
  page.on('response', async (response) => {
    const url = new URL(response.url());
    if (url.hostname === 'cdn.unidrop.io' && response.ok()) readings.cdn++;
    if (url.pathname.startsWith('/api/public/assets/') && response.ok()) readings.origin++;
    if (!response.ok() && response.status() >= 400 && readings.errors.length < 10)
      readings.errors.push([url.pathname, response.status()]);
    const match = url.pathname.match(/^\/api\/public\/spaces\/([^/]+)\/(snapshot|scene)$/);
    if (!match || !response.ok()) return;
    try {
      const { seq } = await response.json();
      readings.versions[match[1] + '/' + match[2]] = seq;
    } catch {
      readings.errors.push([url.pathname, '版本读取失败']);
    }
  });
  page.on('pageerror', (error) => readings.errors.push(error.message.slice(0, 180)));
  try {
    await page.goto(readings.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    readings.build = await page
      .evaluate(async () => (await fetch('/build-info.json', { cache: 'no-store' })).json())
      .catch(() => null);
    await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          let settle;
          const timeout = setTimeout(() => {
            observer.disconnect();
            reject(Error('等待模型和纹理超时'));
          }, 180000);
          function ready() {
            clearTimeout(settle);
            const state = document.querySelector('.viewer')?.dataset;
            if (
              state?.ready !== 'true' ||
              state.modelsPending !== '0' ||
              state.texturesPending !== '0'
            )
              return;
            settle = setTimeout(
              () => {
                clearTimeout(timeout);
                observer.disconnect();
                resolve();
              },
              state.sources === '0' ? 1800 : 6200,
            );
          }
          const observer = new MutationObserver(ready);
          observer.observe(document.documentElement, {
            subtree: true,
            attributes: true,
            attributeFilter: ['data-ready', 'data-models-pending', 'data-textures-pending'],
          });
          ready();
        }),
    );
    const canvas = page.locator('.viewer canvas').first();
    const rect = await canvas.boundingBox();
    const shot = async (name) => {
      readings.shots.push({ name, ...(await page.evaluate(() => window.frameInfo())) });
      await page.screenshot({ path: output + '-' + name + '.png' });
    };
    await shot('initial');
    const start = readings.shots[0];
    console.log(
      id,
      readings.versions,
      start.renderer,
      start.position,
      start.data.modelsFailed,
      output + '-initial.png',
    );
    await write();
    // 以视口比例指定手势，固定步数与时长，在同一默认机位水平转过一小段。
    const from = [rect.x + rect.width * 0.5, rect.y + rect.height * 0.5];
    const dx = -rect.height * 0.05;
    const steps = 72;
    const durationMs = 3000;
    readings.gesture = { from, dx, steps, durationMs };
    const session = touch ? await page.context().newCDPSession(page) : null;
    const gesture = (type, x) =>
      session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x, y: from[1] }],
      });
    if (touch) await gesture('touchStart', from[0]);
    else {
      await page.mouse.move(...from);
      await page.mouse.down();
    }
    await page.evaluate(() => {
      window.recordFrames = true;
    });
    const startTime = performance.now();
    for (let i = 1; i <= steps; i++) {
      const wait = (durationMs * i) / steps - (performance.now() - startTime);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      const x = from[0] + (dx * i) / steps;
      if (touch) await gesture('touchMove', x);
      else await page.mouse.move(x, from[1]);
    }
    if (touch) await gesture('touchEnd');
    else await page.mouse.up();
    await page.evaluate(() => {
      window.recordFrames = false;
    });
    await page.waitForTimeout(800);
    await shot('turn');
    const frames = readings.shots[1].frames;
    const intervals = frames
      .slice(1)
      .map((v, i) => v - frames[i])
      .sort((a, b) => a - b);
    const elapsed = frames.at(-1) - frames[0];
    if (!intervals.length) throw Error('未采集到主画布帧');
    readings.fps = (intervals.length * 1000) / elapsed;
    readings.meanMs = elapsed / intervals.length;
    readings.p95Ms = intervals[Math.ceil(intervals.length * 0.95) - 1];
    console.log(id, 'FPS', readings.fps.toFixed(1), 'P95', readings.p95Ms.toFixed(1), 'ms');
  } catch (error) {
    readings.error = error.message;
    console.error(id, error.message);
    process.exitCode = 1;
    await page.screenshot({ path: output + '-error.png' }).catch(() => {});
  } finally {
    await write();
    await page.close();
  }
}

try {
  for (const id of only.length ? only : ids) {
    if (!ids.includes(id)) throw Error('未知空间编号');
    await capture(id);
  }
} finally {
  await browser.close();
}
