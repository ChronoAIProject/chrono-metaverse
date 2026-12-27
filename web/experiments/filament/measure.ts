import type { Shot } from './render';

const nextFrame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));

export async function measure(
  canvas: HTMLCanvasElement,
  draw: (shot: Shot) => boolean,
  start: number,
  walk: (t: number) => Shot,
) {
  const gl = canvas.getContext('webgl2')!;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const queries: WebGLQuery[] = [];
  await nextFrame();
  draw(walk(0));
  await nextFrame();
  const readyMs = performance.now();
  const firstFrameMs = readyMs - start;
  for (let i = 0; i < 30; i++) {
    await nextFrame();
    draw(walk(0));
  }
  if (ext) gl.getParameter(ext.GPU_DISJOINT_EXT);
  const times: number[] = [];
  let first = 0;
  const count = 180;
  let skipped = 0;
  for (let i = 0; i < count; i++) {
    const time = await nextFrame();
    if (i === 0) first = time;
    const shot = walk(i / (count - 1));
    const query = ext ? gl.createQuery() : null;
    if (query) gl.beginQuery(ext!.TIME_ELAPSED_EXT, query);
    const drawn = draw(shot);
    if (query) {
      gl.endQuery(ext!.TIME_ELAPSED_EXT);
      if (drawn) queries.push(query);
      else gl.deleteQuery(query);
    }
    if (drawn) times.push(time);
    else skipped++;
  }
  const end = await nextFrame();
  const intervals = times.map((time, i) => (times[i + 1] ?? end) - time);
  // 等队列排空后只读一次；丢弃未就绪或计时中断的样本。
  await nextFrame();
  const valid = ext && !gl.getParameter(ext.GPU_DISJOINT_EXT);
  const gpu: number[] = [];
  for (const q of queries) {
    if (valid && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE))
      gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
    gl.deleteQuery(q);
  }
  if (gl.getError() !== gl.NO_ERROR || !times.length) throw new Error('WebGL 计时失败');
  return {
    device: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : '未知',
    readyMs,
    firstFrameMs,
    skipped,
    fps: (times.length * 1000) / (end - first),
    intervals,
    gpu,
  };
}
