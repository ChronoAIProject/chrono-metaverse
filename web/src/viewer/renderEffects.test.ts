import { afterEach, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { RenderEffectsPipeline } from './renderEffects';
import { isMainView, MainViewTarget } from './mainViewTarget';
import { MapReflection } from './mapReflection';
import { poolWater } from './poolWater';
import { addPolishedFloorReflection } from './polishedFloor';

const both = { taa: true, ao: true };
const off = { taa: false, ao: false };
afterEach(() => {
  vi.restoreAllMocks();
});

function setup() {
  const canvas = document.createElement('canvas');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.025, 98765);
  let target: THREE.WebGLRenderTarget | null = null;
  const targets = new Set<THREE.WebGLRenderTarget>();
  const histories: boolean[] = [];
  const jitter: number[] = [];
  const gl = {
    FRAMEBUFFER_COMPLETE: 1,
    checkFramebufferStatus: vi.fn(() => 1),
    getExtension: vi.fn(() => true),
    getParameter: () => 4,
  };
  const render = vi.fn((object: THREE.Object3D) => {
    if (object === scene) jitter.push(camera.projectionMatrix.elements[8]);
    if (object instanceof THREE.Mesh && object.material.name === 'ViewerResolve')
      histories.push(object.material.uniforms.useHistory.value);
  });
  const debug = { onShaderError: vi.fn() };
  const renderer = {
    domElement: canvas,
    capabilities: { logarithmicDepthBuffer: true, maxTextureSize: 8192 },
    getContext: () => gl,
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => {
      target = t;
      if (t) targets.add(t);
    },
    render,
    debug,
    shadowMap: { autoUpdate: true },
    xr: { isPresenting: false, enabled: false },
    state: { buffers: { depth: { setMask: vi.fn() } } },
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(canvas.width, canvas.height),
  } as unknown as THREE.WebGLRenderer;
  const notify = vi.fn();
  const effects = new RenderEffectsPipeline(renderer, notify);
  const draw = () => effects.render(scene, camera);
  return {
    renderer,
    canvas,
    scene,
    camera,
    targets,
    histories,
    jitter,
    gl,
    render,
    debug,
    notify,
    effects,
    draw,
  };
}

it('关闭时直出，打开时保存当前透明度、还原投影，切镜与改尺寸重置历史', () => {
  const { draw, effects, camera, renderer, render, targets, jitter, histories, canvas } = setup();
  const stable = camera.projectionMatrix.clone();
  const inverse = camera.projectionMatrixInverse.clone();
  draw();
  expect(render).toHaveBeenCalledTimes(1);
  expect(targets.size).toBe(0);
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
  effects.set(both);
  draw();
  const dispose = Array.from(targets, (t) => vi.spyOn(t, 'dispose'));
  expect(dispose).toHaveLength(3);
  for (let i = 0; i < 8; i++) draw();
  expect(jitter[1]).toBe(0);
  expect(new Set(jitter.slice(2)).size).toBe(8);
  expect(jitter.slice(2).reduce((a, b) => a + b, 0)).toBeCloseTo(0);
  expect(camera.projectionMatrix).toEqual(stable);
  expect(camera.projectionMatrixInverse).toEqual(inverse);
  expect(renderer.getRenderTarget()).toBeNull();
  expect(targets.size).toBe(3);
  expect(histories).toEqual([false, ...Array(8).fill(true)]);
  camera.position.z = 5;
  draw();
  draw();
  camera.rotation.y = 1;
  draw();
  camera.far = 200;
  camera.updateProjectionMatrix();
  draw();
  draw();
  effects.invalidate();
  draw();
  now.mockReturnValue(2500);
  draw();
  canvas.width++;
  draw();
  expect(histories.slice(-8)).toEqual([false, true, false, false, true, false, false, false]);
  for (const release of dispose) expect(release).toHaveBeenCalledTimes(1);
  effects.set(off);
  render.mockClear();
  draw();
  expect(render).toHaveBeenCalledTimes(1);
  effects.dispose();
});

it('超过预算不分配，缩小窗口恢复，丢失上下文后只重建一次', () => {
  const { canvas, effects, draw, targets, notify, histories, render } = setup();
  effects.set(both);
  canvas.width = 4096;
  canvas.height = 2160;
  draw();
  draw();
  expect(targets.size).toBe(0);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('预算'));
  canvas.width = 640;
  canvas.height = 360;
  draw();
  expect(notify).toHaveBeenLastCalledWith(null);
  canvas.dispatchEvent(new Event('webglcontextlost'));
  render.mockClear();
  draw();
  expect(render).not.toHaveBeenCalled();
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  draw();
  draw();
  expect(histories).toEqual([false, false, true]);
  expect(targets.size).toBe(6);
  effects.dispose();
  notify.mockClear();
  canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(notify).not.toHaveBeenCalled();
});

it.each([both, { taa: false, ao: true }])('按画幅和附件大小保留或省去 MSAA，%o', (options) => {
  const { effects, canvas, draw, targets, notify } = setup();
  effects.set(options);
  for (const [width, height, samples] of [
    [1920, 1080, 4],
    [2560, 1440, 0],
  ] as const) {
    canvas.width = width;
    canvas.height = height;
    targets.clear();
    draw();
    const main = Array.from(targets).find((t) => t instanceof MainViewTarget)!;
    expect(main.samples).toBe(samples);
    expect(targets.size).toBe(options.taa ? 3 : 2);
    expect(notify).not.toHaveBeenCalled();
  }
  effects.dispose();
});

it.each(['缺少扩展', '帧缓冲不完整', '合成失败', '着色器链接失败'])(
  '%s 时恢复画布，锁定故障直至用户重试',
  (kind) => {
    const { gl, draw, effects, renderer, notify, render, debug, scene, histories } = setup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    effects.set(both);
    const original = debug.onShaderError;
    if (kind === '缺少扩展') gl.getExtension.mockReturnValue(false);
    if (kind === '帧缓冲不完整') gl.checkFramebufferStatus.mockReturnValueOnce(0);
    if (kind === '合成失败' || kind === '着色器链接失败') {
      render
        .mockImplementationOnce(() => {})
        .mockImplementationOnce(() => {
          if (kind === '合成失败') throw new Error('模拟特效失败');
          debug.onShaderError();
        });
    }
    draw();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已恢复原画面'));
    expect(renderer.getRenderTarget()).toBeNull();
    expect(render.mock.calls.at(-1)?.[0]).toBe(scene);
    expect(debug.onShaderError).toBe(original);
    render.mockClear();
    draw();
    expect(render).toHaveBeenCalledTimes(1);
    gl.getExtension.mockReturnValue(true);
    effects.set(off);
    effects.set(both);
    draw();
    expect(notify).toHaveBeenLastCalledWith(null);
    expect(histories.at(-1)).toBe(false);
    effects.dispose();
  },
);

it('原场景回调异常还原投影和目标，不吞错重绘', () => {
  const { effects, draw, render, camera, renderer } = setup();
  effects.set(both);
  draw();
  const stable = camera.projectionMatrix.clone();
  render.mockClear().mockImplementationOnce(() => {
    throw new Error('场景自身错误');
  });
  expect(draw).toThrow('场景自身错误');
  expect(render).toHaveBeenCalledTimes(1);
  expect(camera.projectionMatrix).toEqual(stable);
  expect(renderer.getRenderTarget()).toBeNull();
  effects.dispose();
});

it('主视图在离屏目标仍可采集水面倒影，镜面绘制和拾取不能递归', () => {
  const { renderer, camera, scene } = setup();
  const mirror = new MapReflection();
  const draw = vi
    .spyOn(Reflect.get(mirror, 'mirror'), 'onBeforeRender')
    .mockImplementation(() => {});
  const main = new MainViewTarget(100, 100, 0);
  const nested = new THREE.WebGLRenderTarget();
  camera.position.y = 2;
  camera.updateMatrixWorld();
  expect(isMainView(renderer)).toBe(true);
  renderer.setRenderTarget(main);
  expect(mirror.update(renderer, scene, camera, 0)).toBe(true);
  renderer.setRenderTarget(nested);
  expect(mirror.update(renderer, scene, camera, 0)).toBe(false);
  expect(draw).toHaveBeenCalledTimes(1);
  mirror.dispose();
  main.dispose();
  nested.dispose();
});

it('泳池和抛光地面在主画面采集倒影，嵌套绘制与投影抖动不重复采集', () => {
  const { renderer, camera, scene, render, effects } = setup();
  const main = new MainViewTarget(300, 150, 4);
  const nested = new THREE.WebGLRenderTarget();
  const geometry = new THREE.BoxGeometry(2, 0.1, 2);
  const group = new THREE.Group();
  const slab = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  const pool = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  camera.position.y = 3;
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  main.stableProjection.copy(camera.projectionMatrix);
  addPolishedFloorReflection(slab, [pool]);
  poolWater(pool.material, {
    citySky: { value: null },
    cityHasSky: { value: false },
    citySkyYaw: { value: 0 },
  });
  const mirror = vi.spyOn(MapReflection.prototype, 'update').mockReturnValue(true);
  const draw = () => {
    slab.onBeforeRender(renderer, scene, camera, geometry, slab.material, group);
    pool.material.onBeforeRender(renderer, scene, camera, geometry, pool, group);
  };
  const time = vi.spyOn(performance, 'now').mockReturnValue(200);
  renderer.setRenderTarget(nested);
  draw();
  expect(mirror).not.toHaveBeenCalled();
  expect(render).not.toHaveBeenCalled();
  renderer.setRenderTarget(main);
  render.mockImplementation(() => {
    expect(isMainView(renderer)).toBe(false);
    expect(pool.visible).toBe(false);
  });
  draw();
  expect(pool.visible).toBe(true);
  expect(mirror).toHaveBeenCalledTimes(1);
  expect(renderer.getRenderTarget()).toBe(main);
  camera.projectionMatrix.elements[8] += 0.001;
  draw();
  expect(render).toHaveBeenCalledTimes(1);
  time.mockReturnValue(320);
  draw();
  expect(render).toHaveBeenCalledTimes(2);
  renderer.setRenderTarget(null);
  for (const resource of [geometry, slab.material, pool.material, main, nested, effects])
    resource.dispose();
});
