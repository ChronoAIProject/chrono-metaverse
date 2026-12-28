import * as THREE from 'three';
import { createResolveMaterial } from './effectShader';
import { MainViewTarget } from './mainViewTarget';

export interface RenderEffects {
  readonly taa: boolean;
  readonly ao: boolean;
}

// 8 个偏移的均值为零。切镜、重建或切换选项时从无偏移帧开始。
const offsets = [
  [1, -3],
  [-1, 3],
  [5, 1],
  [-3, -5],
  [-5, 5],
  [-7, -1],
  [3, 7],
  [7, -7],
] as const;
const maxBytes = 128 * 1024 * 1024;
const unavailable = '当前设备不支持所需的画质缓冲区，已恢复原画面。';
const tooLarge = '当前分辨率超出画质缓冲区预算，已恢复原画面。缩小窗口后会重新尝试。';

function historyTarget(width: number, height: number) {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    depthBuffer: false,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
  });
}

/** 仅在用户开启效果时构建，所有目标由本对象独占。 */
class EffectBuffers {
  readonly main: MainViewTarget;
  private write: THREE.WebGLRenderTarget;
  private read: THREE.WebGLRenderTarget | null;
  private readonly resolve = createResolveMaterial();
  private readonly present = new THREE.ShaderMaterial({
    name: 'ViewerPresent',
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    blending: THREE.NoBlending,
    uniforms: { result: { value: null }, original: { value: null } },
    vertexShader: this.resolve.vertexShader,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform highp sampler2D result, original;
      void main() {
        gl_FragColor = vec4(texture2D(result, vUv).rgb, texture2D(original, vUv).a);
      }
    `,
  });
  private readonly screen = new THREE.Mesh(new THREE.BufferGeometry(), this.resolve);
  private readonly ortho = new THREE.OrthographicCamera();
  private readonly inverse = new THREE.Matrix4();
  private readonly previousVP = new THREE.Matrix4();
  private readonly previousPosition = new THREE.Vector3();
  private readonly previousRotation = new THREE.Quaternion();
  private readonly jitter = new THREE.Vector2();
  private previousTime = -Infinity;
  private previousFocal = 0;
  private previousFar = 0;
  private index = 0;
  private first = true;

  constructor(width: number, height: number, samples: number, effects: RenderEffects) {
    this.main = new MainViewTarget(width, height, samples);
    this.read = effects.taa ? historyTarget(width, height) : null;
    this.write = historyTarget(width, height);
    this.screen.frustumCulled = false;
    this.screen.geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
    );
    this.screen.geometry.setAttribute(
      'uv',
      new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2),
    );
    const u = this.resolve.uniforms;
    u.currentColor!.value = this.main.texture;
    u.currentDepth!.value = this.main.depthTexture;
    u.texelSize!.value.set(1 / width, 1 / height);
    u.useAO!.value = effects.ao;
    this.present.uniforms.original!.value = this.main.texture;
  }

  check(renderer: THREE.WebGLRenderer) {
    const gl = renderer.getContext();
    for (const target of [this.main, this.write, this.read]) {
      if (!target) continue;
      renderer.setRenderTarget(target);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw new Error('画质缓冲区附件不完整');
    }
  }

  invalidate() {
    this.previousTime = -Infinity;
    this.index = 0;
  }

  drawScene(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const { main } = this;
    const now = performance.now();
    const projection = camera.projectionMatrix;
    const focal = projection.elements[5]!;
    const useHistory =
      !!this.read &&
      now - this.previousTime < 250 &&
      this.previousFar === camera.far &&
      Math.abs(focal / this.previousFocal - 1) < 0.1 &&
      this.previousPosition.distanceToSquared(camera.position) < 4 &&
      Math.abs(this.previousRotation.dot(camera.quaternion)) > 0.99;
    const u = this.resolve.uniforms;
    u.stationary!.value =
      useHistory &&
      main.stableProjection.equals(projection) &&
      this.previousPosition.equals(camera.position) &&
      Math.abs(this.previousRotation.dot(camera.quaternion)) > 1 - 1e-12;
    main.stableProjection.copy(projection);
    this.inverse.copy(camera.projectionMatrixInverse);
    const [x, y] = useHistory ? offsets[this.index % offsets.length]! : [0, 0];
    const dx = x / (16 * main.width),
      dy = y / (16 * main.height);
    try {
      if (useHistory) {
        projection.elements[8] -= 2 * dx;
        projection.elements[9] -= 2 * dy;
        camera.projectionMatrixInverse.copy(projection).invert();
      }
      renderer.render(scene, camera);
      u.inverseProjection!.value.copy(camera.projectionMatrixInverse);
      u.previousFromView!.value.multiplyMatrices(this.previousVP, camera.matrixWorld);
      u.previousLogFar!.value = Math.log2(this.previousFar + 1);
      u.logFar!.value = Math.log2(camera.far + 1);
      u.jitterDelta!.value.set(this.jitter.x - dx, this.jitter.y - dy);
      u.useHistory!.value = useHistory;
      this.previousVP.multiplyMatrices(projection, camera.matrixWorldInverse);
      this.previousPosition.copy(camera.position);
      this.previousRotation.copy(camera.quaternion);
      this.jitter.set(dx, dy);
      this.previousTime = now;
      this.previousFocal = focal;
      this.previousFar = camera.far;
      this.index = useHistory ? this.index + 1 : 0;
    } finally {
      projection.copy(main.stableProjection);
      camera.projectionMatrixInverse.copy(this.inverse);
    }
  }

  composite(renderer: THREE.WebGLRenderer) {
    // WebGL 链接错误默认只记日志。首次实际使用时检查，作用域只包含两个全屏材质。
    const debug = renderer.debug;
    const previous = debug.onShaderError;
    let failed = false;
    if (this.first)
      debug.onShaderError = (...args) => {
        failed = true;
        previous?.(...args);
      };
    try {
      this.resolve.uniforms.history!.value = this.read?.texture ?? this.main.texture;
      this.screen.material = this.resolve;
      renderer.setRenderTarget(this.write);
      renderer.render(this.screen, this.ortho);
      this.present.uniforms.result!.value = this.write.texture;
      this.screen.material = this.present;
      renderer.setRenderTarget(null);
      renderer.render(this.screen, this.ortho);
      if (failed) throw new Error('后处理着色器编译失败');
      this.first = false;
      if (this.read) {
        const old = this.read;
        this.read = this.write;
        this.write = old;
      }
    } finally {
      debug.onShaderError = previous;
    }
  }

  dispose() {
    this.main.dispose();
    this.read?.dispose();
    this.write.dispose();
    this.resolve.dispose();
    this.present.dispose();
    this.screen.geometry.dispose();
  }
}

export class RenderEffectsPipeline {
  private effects: RenderEffects = { taa: false, ao: false };
  private buffers: EffectBuffers | null = null;
  private readonly size = new THREE.Vector2();
  private failed = false;
  private reason: string | null = null;
  private lost = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly notify?: (reason: string | null) => void,
  ) {
    renderer.domElement.addEventListener('webglcontextlost', this.onLost);
    renderer.domElement.addEventListener('webglcontextrestored', this.onRestored);
  }

  set(effects: RenderEffects) {
    if (this.effects.taa === effects.taa && this.effects.ao === effects.ao) return;
    this.effects = { ...effects };
    this.release();
    this.report(null);
  }

  invalidate() {
    this.buffers?.invalidate();
  }

  private report(reason: string | null) {
    if (reason !== this.reason) {
      this.reason = reason;
      this.notify?.(reason);
    }
  }

  private release() {
    this.buffers?.dispose();
    this.buffers = null;
    this.failed = false;
  }

  private readonly onLost = () => {
    this.lost = true;
    this.release();
    if (this.effects.taa || this.effects.ao) this.report('图形上下文已丢失，正在等待浏览器恢复。');
  };

  private readonly onRestored = () => {
    this.lost = false;
    this.release();
    this.report(null);
  };

  private allocate(width: number, height: number) {
    const renderer = this.renderer;
    const gl = renderer.getContext();
    // 画布的 MSAA 有助于保留运动中的细杆和树冠。高像素比下先省去多采样附件。
    const canvasSamples = Math.min(4, gl.getParameter(gl.SAMPLES));
    const bytesPerPixel = this.effects.taa ? 24 : 16;
    const samples =
      width * height * (bytesPerPixel + canvasSamples * 8) <= maxBytes ? canvasSamples : 0;
    if (
      width * height * bytesPerPixel > maxBytes ||
      Math.max(width, height) > renderer.capabilities.maxTextureSize
    ) {
      this.failed = true;
      this.report(tooLarge);
      return;
    }
    if (
      !renderer.capabilities.logarithmicDepthBuffer ||
      !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))
    ) {
      this.failed = true;
      this.report(unavailable);
      return;
    }
    this.buffers = new EffectBuffers(width, height, samples, this.effects);
    this.buffers.check(renderer);
    this.report(null);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    if (this.lost) return;
    const renderer = this.renderer;
    if (!this.effects.taa && !this.effects.ao) {
      renderer.render(scene, camera);
      return;
    }
    const { width, height } = renderer.domElement;
    if (width !== this.size.x || height !== this.size.y) {
      this.release();
      this.size.set(width, height);
    }
    let drawingScene = false;
    try {
      if (!this.buffers && !this.failed) this.allocate(width, height);
      if (this.buffers) {
        renderer.setRenderTarget(this.buffers.main);
        drawingScene = true;
        this.buffers.drawScene(renderer, scene, camera);
        drawingScene = false;
        this.buffers.composite(renderer);
        return;
      }
    } catch (error) {
      // 场景回调自身的错误仍交由查看器处理，不吞错或重画有问题的场景。
      if (drawingScene) throw error;
      this.release();
      this.failed = true;
      this.report(unavailable);
      console.warn('画质增强已停用', error);
    } finally {
      if (renderer.getRenderTarget() !== null) renderer.setRenderTarget(null);
    }
    renderer.render(scene, camera);
  }

  dispose() {
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onRestored);
    this.release();
  }
}
