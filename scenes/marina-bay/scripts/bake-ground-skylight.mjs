// Run in a loaded, standalone Marina Bay viewer with its scene, renderer and Three.js namespace.
// The PNG's first row is the smallest member Z. Encode its red channel as a lossless WebP.
// Pass the output array of ground-skylight-weights.py for directional daylight.
// Without weights, the two interleaved 24-ray groups sample a uniform sky.
export async function bakeGroundSkylight(scene, renderer, THREE, weights) {
  if (
    weights &&
    (!weights.length ||
      weights.length % 2 ||
      weights.some((w) => !Number.isFinite(w) || w < 0))
  )
    throw new Error("Expected two equal-size groups of finite sky weights");
  if (
    weights &&
    Math.abs(weights.reduce((a, b) => a + b, 0) / weights.length - 1) > 1e-6
  )
    throw new Error("Sky weights must have a mean of one");
  const size = 1024;
  const span = 2048;
  const center = new THREE.Vector2(-95, 530);
  const groundY = -60.18;
  const halfSamples = weights ? weights.length / 2 : 24;
  const casters = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000);
  const materials = new Map();
  const slope = { value: new THREE.Vector2() };
  const cosine = { value: 1 };
  function casterMaterial(source) {
    const cutout = source.alphaTest > 0 && (source.map || source.alphaMap);
    const key = cutout ? source : null;
    if (materials.has(key)) return materials.get(key);
    const material = new THREE.MeshBasicMaterial({
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
    });
    if (cutout) {
      material.map = source.map;
      material.alphaMap = source.alphaMap;
      material.alphaTest = source.alphaTest;
    }
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, {
        slope,
        cosine,
        groundY: { value: groundY },
        center: { value: center },
        span: { value: span },
      });
      shader.vertexShader =
        `uniform vec2 slope, center;
        uniform float groundY, span;
        varying float heightFromGround;
        ` +
        shader.vertexShader.replace(
          "#include <project_vertex>",
          `
          #include <project_vertex>
          vec4 p = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            p = instanceMatrix * p;
          #endif
          p = modelMatrix * p;
          heightFromGround = p.y - groundY;
          vec2 groundPoint = p.xz - slope * heightFromGround;
          gl_Position = vec4((groundPoint - center) * (2.0 / span), 0.0, 1.0);
        `,
        );
      const end = shader.fragmentShader.lastIndexOf("}");
      shader.fragmentShader =
        "uniform float cosine; varying float heightFromGround;\n" +
        shader.fragmentShader.slice(0, end) +
        `
        if (heightFromGround < 0.55) discard;
        float blocked = 1.0 - smoothstep(18.0, 45.0, heightFromGround / cosine);
        gl_FragColor = vec4(vec3(blocked), 1.0);
      }`;
    };
    materials.set(key, material);
    return material;
  }
  scene.updateMatrixWorld(true);
  scene.traverseVisible((mesh) => {
    if (
      !mesh.isMesh ||
      mesh.isSkinnedMesh ||
      !mesh.geometry?.attributes.position
    )
      return;
    let entity;
    for (let parent = mesh; parent && !entity; parent = parent.parent)
      entity = parent.userData.entities?.[0]?.entity;
    if (!entity?.props?.background) return;
    const box = new THREE.Box3().setFromObject(mesh);
    const extent = span / 2 + 50;
    if (
      box.max.y < groundY + 0.55 ||
      box.max.x < center.x - extent ||
      box.min.x > center.x + extent ||
      box.max.z < center.y - extent ||
      box.min.z > center.y + extent
    )
      return;
    const source = [mesh.material].flat();
    if (
      source.some(
        (m) =>
          !m?.visible ||
          m.isShaderMaterial ||
          (m.transparent && m.opacity < 0.7),
      )
    )
      return;
    const copy = mesh.clone(false);
    copy.material = Array.isArray(mesh.material)
      ? source.map(casterMaterial)
      : casterMaterial(source[0]);
    copy.matrixAutoUpdate =
      copy.matrixWorldAutoUpdate =
      copy.frustumCulled =
        false;
    copy.matrix.copy(mesh.matrixWorld);
    copy.matrixWorld.copy(mesh.matrixWorld);
    copy.onBeforeRender = copy.onAfterRender = () => {};
    copy.castShadow = copy.receiveShadow = false;
    casters.add(copy);
  });
  const blocked = new Float32Array(size * size);
  const rgba = new Uint8Array(size * size * 4);
  const target = new THREE.WebGLRenderTarget(size, size, {
    depthBuffer: false,
    stencilBuffer: false,
  });
  const previous = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color()).clone();
  const alpha = renderer.getClearAlpha();
  try {
    renderer.setRenderTarget(target);
    renderer.setClearColor(0, 0);
    for (let pass = 0; pass < 2; pass++) {
      for (let j = 0; j < halfSamples; j++) {
        const mu = Math.sqrt((j + (pass ? 0.75 : 0.25)) / halfSamples);
        const azimuth = 2.39996323 * j + pass * 2.06;
        const tangent = Math.sqrt(1 - mu * mu) / mu;
        cosine.value = mu;
        slope.value.set(
          Math.cos(azimuth) * tangent,
          Math.sin(azimuth) * tangent,
        );
        renderer.clear();
        renderer.render(casters, camera);
        renderer.readRenderTargetPixels(target, 0, 0, size, size, rgba);
        const weight = weights?.[pass * halfSamples + j] ?? 1;
        for (let i = 0; i < blocked.length; i++)
          blocked[i] += ((rgba[i * 4] / (255 * halfSamples)) * weight) / 2;
        if (j % 6 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  } finally {
    renderer.setRenderTarget(previous);
    renderer.setClearColor(clear, alpha);
    target.dispose();
    for (const material of materials.values()) material.dispose();
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  const output = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const gray = Math.round(255 * blocked[i]);
    output.data.set([gray, gray, gray, 255], i * 4);
  }
  ctx.putImageData(output, 0, 0);
  return canvas;
}
