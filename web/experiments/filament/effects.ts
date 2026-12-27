import { RenderEffectsPipeline } from '../../src/viewer/renderEffects';
import { measure } from './measure';
import { height, loadScene, shots, threeView, walk, width, type Shot } from './render';

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const names = ['courtyard', 'cane', 'glass'];
const off = { taa: false, ao: false };

// 对完整画面采样。除藤椅外，另看远处细杆、树叶与亮背景的交界。
function sampleLuma(canvas: HTMLCanvasElement) {
  const copy = document.createElement('canvas');
  copy.width = width;
  copy.height = height;
  const context = copy.getContext('2d')!;
  context.drawImage(canvas, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  const luma = new Float32Array(data.length / 4);
  for (let i = 0; i < data.length; i += 4) {
    luma[i / 4] = 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
  }
  return luma;
}

function compareLuma(sample: Float32Array, reference: Float32Array) {
  let full = 0,
    cane = 0,
    skyline = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const squared = (sample[i]! - reference[i]!) ** 2;
      full += squared;
      if (x >= 280 && x < 920 && y >= 505) cane += squared;
      if (x >= 1120 && y < 240) skyline += squared;
    }
  }
  return {
    full: Math.sqrt(full / (width * height)),
    cane: Math.sqrt(cane / (640 * (height - 505))),
    skyline: Math.sqrt(skyline / ((width - 1120) * 240)),
  };
}

// 与生产查看器使用同一管线。计时和画面读回分开，避免同步读像素阻塞 GPU。
export async function benchmark(mode: string) {
  const canvas = document.querySelector('canvas')!;
  canvas.width = width;
  canvas.height = height;
  const assets = await loadScene();
  if (assets.parts.length !== 7) throw new Error('滨海湾对照模型数变化，请重新检查机位');
  const start = performance.now();
  const { renderer, scene, camera, draw: direct } = await threeView(canvas, assets);
  const effects = new RenderEffectsPipeline(renderer, (reason) => {
    if (reason) throw new Error('未能启用画质效果：' + reason);
  });
  const options = { taa: mode === 'taa' || mode === 'both', ao: mode === 'ao' || mode === 'both' };
  effects.set(options);
  const { info } = renderer;
  info.autoReset = false;
  function draw({ eye, target }: Shot) {
    info.reset();
    camera.position.set(...eye);
    camera.lookAt(...target);
    effects.render(scene, camera);
    return true;
  }
  const timings = await measure(canvas, draw, start, walk);
  const calls = info.render.calls;
  const images: Record<string, string> = {};
  const samples: Float32Array[] = [];
  function save(name: string) {
    images[name] = canvas.toDataURL();
  }
  // 沿同一轨迹另外跑到中间帧，保存移动中的前后遮挡，不干扰 GPU 计时。
  effects.invalidate();
  for (let i = 0; i <= 90; i++) {
    await nextFrame();
    draw(walk(i / 179));
  }
  save('moving');
  for (const [i, shot] of shots.entries()) {
    effects.invalidate();
    for (let frame = 0; frame < 24; frame++) {
      await nextFrame();
      draw(shot);
      if (frame === 0 && i === 2) save('cut');
      if (i === 1 && frame >= 16 && !options.ao) samples.push(sampleLuma(canvas));
    }
    save(names[i]!);
  }
  // 只清背景，确保无几何处的颜色保持一致。
  scene.visible = false;
  effects.invalidate();
  draw(shots[2]!);
  save('background');
  scene.visible = true;
  const memory = { ...info.memory };
  effects.set(off);
  draw(shots[1]!);
  save('restored');
  const released = { ...info.memory };

  // 重新启用再画同一目标，检查切镜后第一帧是否混入旧历史。
  effects.set(options);
  effects.invalidate();
  draw(shots[2]!);
  save('fresh');
  effects.dispose();
  const disposed = { ...info.memory };
  const phases = [];
  if (!options.ao) {
    direct(shots[1]!);
    save('direct');
    // 以两倍宽高原生采样，缩回原尺寸后用作藤编细节参考。
    renderer.setSize(2 * width, 2 * height, false);
    direct(shots[1]!);
    const reference = document.createElement('canvas');
    reference.width = width;
    reference.height = height;
    reference.getContext('2d')!.drawImage(canvas, 0, 0, width, height);
    images.reference = reference.toDataURL();
    const truth = sampleLuma(reference);
    for (const sample of samples) phases.push(compareLuma(sample, truth));
  }
  const gl = renderer.getContext();
  if (gl.getError() !== gl.NO_ERROR) throw new Error('画面验收时发生 WebGL 错误');
  return { images, calls, memory, released, disposed, timings, phases };
}

// 所有差值都在原分辨率截屏上计算，拼图只供人看。
export async function compare(sources: Record<string, string>) {
  const sheet = document.createElement('canvas');
  sheet.width = 2 * width;
  sheet.height = 2 * (height + 56) + 50;
  const context = sheet.getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = '#11232d';
  context.fillRect(0, 0, sheet.width, sheet.height);
  context.font = '600 25px system-ui';
  context.fillStyle = '#fff';
  context.fillText(
    'One Fullerton   ·   Map Data © 2026 SLA   ·   Poly Haven (CC0)   ·   入口纹理改编自 Андрей Бобровский (CC BY 3.0)',
    22,
    sheet.height - 16,
  );
  const pixels: Record<string, Uint8ClampedArray> = {};
  const legend: Record<string, string> = {
    native: 'Three.js r184 · MSAA',
    taa: 'TAA',
    ao: 'SSAO',
    both: 'TAA + SSAO',
  };
  for (const [name, url] of Object.entries(sources)) {
    const image = new Image();
    image.src = url;
    await image.decode();
    const i = Object.keys(legend).indexOf(name);
    const x = (i % 2) * width;
    const y = Math.floor(i / 2) * (height + 56);
    context.drawImage(image, x, y + 56);
    pixels[name] = context.getImageData(x, y + 56, width, height).data;
    context.fillText(legend[name]!, x + 22, y + 37);
  }
  let contact = 0,
    paving = 0;
  let darkened = 0,
    darkSum = 0;
  const luma = (image: string, offset: number) => {
    const p = pixels[image]!;
    return p[offset]! * 0.2126 + p[offset + 1]! * 0.7152 + p[offset + 2]! * 0.0722;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const before = luma('native', i);
      const delta = before - luma('ao', i);
      darkSum += delta;
      // 取同一机位的花槽与地面接缝，再用开阔石铺地面作对照。
      if (x >= 1048 && x < 1236 && y >= 523 && y < 582) contact += delta;
      if (x >= 335 && x < 578 && y >= 330 && y < 372) paving += delta;
      if (delta >= 4) darkened++;
    }
  }
  return {
    sheet: sheet.toDataURL('image/jpeg', 0.94),
    darkPercent: (100 * darkened) / (width * height),
    averageDarkening: darkSum / (width * height),
    contactDarkening: contact / (188 * 59),
    pavingDarkening: paving / (243 * 42),
  };
}
