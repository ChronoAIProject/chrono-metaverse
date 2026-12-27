import { width, height, loadScene, threeView, filamentView, type Shot } from './render';

const canvas = (id: string) => document.querySelector<HTMLCanvasElement>('#' + id)!;
const three = canvas('three');
const filament = canvas('filament');
const figure = document.querySelector('figure')!;
const status = document.querySelector('output')!;
const split = document.querySelector<HTMLInputElement>('#split')!;
const ao = document.querySelector<HTMLInputElement>('#ao')!;
const taa = document.querySelector<HTMLInputElement>('#taa')!;
const play = document.querySelector<HTMLButtonElement>('#play')!;
const buttons = document.querySelectorAll<HTMLButtonElement>('[data-shot]');
const shots: Shot[] = [
  { eye: [-4.6, 1.64, 11.8], target: [2.3, 1.34, 19] },
  { eye: [-4.9, 1.29, 11.7], target: [-3.38, 0.9, 13.46] },
  { eye: [-2.45, 1.68, 17], target: [4.1, 1.39, 20.65] },
];

// 从雨棚走到庭院，一边前进一边转向玻璃门。
export function walk(t: number): Shot {
  return {
    eye: [-4.45 + 2.5 * t, 1.68, 11.8 + 6.5 * t],
    target: [2.5 + 2 * t, 1.39, 19.45 + 1.5 * t],
  };
}

function reveal(value: string) {
  split.value = value;
  figure.style.setProperty('--split', value + '%');
  document.querySelector('#left')!.setAttribute('aria-pressed', String(value === '100'));
  document.querySelector('#right')!.setAttribute('aria-pressed', String(value === '0'));
  split.setAttribute('aria-valuetext', 'Three.js 占 ' + value + '%');
  figure.querySelector<HTMLElement>('.divider')!.hidden = value === '0' || value === '100';
}

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
async function init() {
  for (const c of [three, filament]) {
    c.width = width;
    c.height = height;
  }
  const assets = await loadScene();
  // 自动测量时，每个页面只初始化一个渲染器。
  const test = new URLSearchParams(location.search).get('test');
  if (test) {
    const { measure } = await import('./measure');
    reveal(test === 'three' ? '100' : '0');
    status.hidden = true;
    const start = performance.now();
    if (test === 'three') {
      const active = await threeView(three, assets);
      return measure(three, active.draw, start, walk);
    }
    const active = await filamentView(filament, assets);
    active.configure(test === 'both' || test === 'ao', test === 'both' || test === 'taa');
    return measure(filament, active.draw, start, walk);
  }

  status.value = '初始化 Three.js 和 Filament…';
  const one = await threeView(three, assets);
  const two = await filamentView(filament, assets);
  let shot = shots[0]!;
  let animation = 0;
  let progress = 0;
  let playing = false;
  function draw() {
    one.draw(shot);
    two.draw(shot);
  }
  // 相机跳转后留出历史帧供 TAA 收敛，静止时不继续占用 GPU。
  function settle() {
    cancelAnimationFrame(animation);
    let remaining = taa.checked ? 24 : 2;
    function render() {
      draw();
      if (--remaining > 0) animation = requestAnimationFrame(render);
      else figure.dataset.ready = 'true';
    }
    delete figure.dataset.ready;
    animation = requestAnimationFrame(render);
  }
  function configure() {
    two.configure(ao.checked, taa.checked);
    if (!playing) settle();
  }
  function pause() {
    playing = false;
    play.textContent = progress === 1 ? '重新播放' : '继续漫游';
    settle();
  }
  function select(index: number) {
    playing = false;
    progress = 0;
    play.textContent = '播放漫游';
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(index === i)));
    shot = shots[index]!;
    settle();
  }
  buttons.forEach((button, i) => (button.onclick = () => select(i)));
  ao.onchange = taa.onchange = configure;
  split.oninput = () => reveal(split.value);
  document.querySelector('button#left')!.addEventListener('click', () => reveal('100'));
  document.querySelector('button#right')!.addEventListener('click', () => reveal('0'));
  document.querySelector('button#reset')!.addEventListener('click', () => reveal('50'));
  play.onclick = () => {
    if (playing) return pause();
    cancelAnimationFrame(animation);
    delete figure.dataset.ready;
    buttons.forEach((button) => button.setAttribute('aria-pressed', 'false'));
    playing = true;
    play.textContent = '暂停漫游';
    if (progress === 1) progress = 0;
    const start = performance.now() - progress * 6000;
    function tick(now: number) {
      progress = Math.max(0, Math.min(1, (now - start) / 6000));
      shot = walk(progress);
      draw();
      if (progress === 1) pause();
      else animation = requestAnimationFrame(tick);
    }
    animation = requestAnimationFrame(tick);
  };
  reveal(split.value);
  configure();
  await frame();
  status.hidden = true;
}

function failed(error: unknown) {
  status.hidden = false;
  status.textContent = String(error);
  console.error(error);
}
window.addEventListener('unhandledrejection', (e) => failed(e.reason));
window.addEventListener('error', (e) => failed(e.message));
export const ready = init().catch((error) => {
  failed(error);
  throw error;
});
