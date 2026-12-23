// Vite 将本文件追加到整景验收入口，在 Chrome 内执行。
function mapState() {
  const map = viewer.environment.map;
  const patches = [...map.patches];
  const missing = patches.filter(
    ([, p]) => !p.ancestor || !p.mesh.material.map?.image?.width,
  ).length;
  const parents = patches.filter(([id, p]) => p.ancestor && p.ancestor !== id);
  return {
    map: { ...host.dataset },
    credits: credits(),
    chosen: map.visible.length,
    patches: patches.length,
    missing,
    parents: parents.length,
    credit: map.credit.title,
    tileKeys: patches.map(([id, p]) => [id, p.ancestor]).sort(),
  };
}
function checkGL() {
  const code = gl.getError();
  if (code || gl.isContextLost()) throw Error('WebGL ' + code);
}
function cameraStats() {
  return {
    eye: viewer.camera.position.toArray(),
    target: viewer.controls.target.toArray(),
    matrix: viewer.camera.matrixWorld.toArray(),
    projection: viewer.camera.projectionMatrix.toArray(),
    width: gl.drawingBufferWidth,
    height: gl.drawingBufferHeight,
    fov: viewer.camera.fov,
    time,
  };
}
function drawStats() {
  return {
    calls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    ...renderer.info.memory,
    programs: renderer.info.programs.length,
  };
}
function materialsAndGroups(ids) {
  const groups = {
    trees: new Set(),
    leaves: new Set(),
    streetTree: new Set(),
    road: new Set(),
    pavement: new Set(),
    frontage: new Set(),
    blocks: new Set(),
    shore: new Set(),
    ground: new Set(),
    newFront: new Set(),
    vergeLitter: new Set(),
    treeBeds: new Set(),
  };
  const leaf = new Set(),
    photo = new Set(),
    ao = new Set(),
    selected = {};
  const streetIds = new Set(Object.values(ids));
  const trees = new RegExp('canopy|trees|tree-|crown|forest|palms|planting', 'i');
  viewer.content.traverse((holder) => {
    const e = holder.userData.entities?.[0]?.entity;
    if (!e?.assetHash) return;
    const id = e.entityId;
    const active = holder.visible;
    if (active) {
      if (e.props?.foliageMaterials || trees.test(id)) groups.trees.add(holder);
      if (id === ids.trees) groups.streetTree.add(holder);
      if (id === ids.road) groups.road.add(holder);
      if (id === ids.pavement) groups.pavement.add(holder);
      if (id === ids.frontage) groups.frontage.add(holder);
      if (id === 'bay.fullerton-dining-terraces' || id === 'bay.fullerton-middle-terraces')
        groups.shore.add(holder);
    }
    holder.traverse((n) => {
      if (active && n.visible && id === ids.frontage && /^street[ _]frontage/i.test(n.name))
        groups.newFront.add(n);
      if (!n.isMesh) return;
      if (active && n.visible && id === ids.road && /^verge[ _]litter/i.test(n.name))
        groups.vergeLitter.add(n);
      if (active && n.visible && id === ids.pavement && n.material?.name === 'Tree beds')
        groups.treeBeds.add(n);
      for (const m of [n.material].flat()) {
        const shader = m.customProgramCacheKey();
        if (shader.includes('leaf-transmission')) leaf.add(m);
        if (shader.includes('photo-finish')) photo.add(m);
        const hash = m.aoMap?.image?.src?.split('/').pop();
        if (hash?.length === 64) ao.add(hash);
        if (active && m.visible && e.props?.foliageMaterials?.includes(m.name))
          groups.leaves.add(m);
        if (streetIds.has(id)) {
          (selected[id] ??= []).push({
            mesh: n.name,
            name: m.name,
            type: m.type,
            color: !!m.map,
            normal: !!m.normalMap,
            roughness: !!m.roughnessMap,
            alphaTest: m.alphaTest,
            transparent: m.transparent,
            leaf: leaf.has(m),
            photo: photo.has(m),
            colorSpace: m.map?.colorSpace,
          });
        }
      }
    });
  });
  for (const item of viewer.externalContent.items) {
    if (item.credit.dataset.format !== 'mvt') continue;
    for (const { mesh } of item.nodes.values())
      if (mesh.visible)
        for (const mat of [mesh.material].flat()) if (mat.visible) groups.blocks.add(mat);
  }
  for (const { mesh } of viewer.environment.map.patches.values())
    if (mesh.visible) groups.ground.add(mesh);
  const blocks = [...groups.blocks].map((m) => ({
    city: m.defines?.CITY_FINISHES === 1,
    street: m.defines?.STREET_DETAIL === 1,
  }));
  return {
    groups,
    materials: { leaf: leaf.size, photo: photo.size, ao: [...ao].sort(), selected, blocks },
  };
}
async function quiet() {
  await settled(() => host.dataset.mapPending === '0' && credits().every((c) => !+c.pending));
  await nextFrame();
  draw();
  draw();
}
async function drive(pair, delta) {
  const samples = [];
  const count = 120;
  const at = (t) => {
    const [eye, target] = pair.map((v) => v.map((x, i) => x + delta[i] * t));
    viewer.moveToPose({ eye, target }, false);
    draw();
  };
  for (let i = 0; i <= 12; i++) {
    await nextFrame();
    time += 1000 / 60;
    at(0);
  }
  await quiet();
  for (let i = 0; i < count; i++) {
    const tick = await nextFrame();
    time += 1000 / 60;
    const start = now();
    at(i / (count - 1));
    const cpu = now() - start;
    samples.push({
      tick,
      cpu,
      ...cameraStats(),
      ...drawStats(),
      pending: +host.dataset.mapPending,
      ready: host.dataset.mapReady === 'true',
    });
  }
  const end = await nextFrame();
  const frameMs = measure(samples.map((s, i) => (samples[i + 1]?.tick ?? end) - s.tick));
  await quiet();
  checkGL();
  return {
    samples,
    frameMs,
    cpuMs: measure(samples.map((s) => s.cpu)),
    fps: 1000 / frameMs.mean,
    calls: measure(samples.map((s) => s.calls)),
    triangles: measure(samples.map((s) => s.triangles)),
    ready: samples.filter((s) => s.ready).length,
    pending: samples.filter((s) => s.pending > 0).length,
    durationMs: end - samples[0].tick,
    last: mapState(),
  };
}
// 拍摄正式静帧后重放路线补录缺少的瓦片。此过程不计入性能测试。
window.audit.prepareTiles = async function ({ poses, routes }) {
  for (const key of Object.keys(poses)) {
    if (!routes[key]) continue;
    const pair = poses[key],
      shift = routes[key];
    shots[key] = pair;
    await stage(key);
    for (let i = 0; i < 120; i++) {
      time += 1000 / 60;
      const [eye, target] = pair.map((v) => v.map((x, j) => x + (shift[j] * i) / 119));
      viewer.moveToPose({ eye, target }, false);
      draw();
      if (+host.dataset.mapPending || credits().some((c) => +c.pending)) await quiet();
    }
    await quiet();
    checkGL();
  }
};
window.audit.inspectShot = async function ({ key, pair, ids, mode, delta }) {
  shots[key] = pair;
  await stage(key);
  await quiet();
  const frame = { camera: cameraStats(), ...drawStats(), layers: mapState() };
  if (mode === 'perf') {
    frame.runtime = await drive(pair, delta);
    return frame;
  }
  const original = pixels(renderer.domElement);
  frame.png = canvas.toDataURL();
  const { groups, materials } = materialsAndGroups(ids);
  frame.materials = materials;
  frame.controls = {};
  const controls = mode === 'fault' ? ['ground'] : mode === 'replay' ? [] : Object.keys(groups);
  for (const group of controls) {
    const set = groups[group];
    if (!set.size) continue;
    let hidden, png;
    try {
      for (const x of set) x.visible = false;
      draw();
      hidden = compare(original, pixels(renderer.domElement));
      if (hidden.strong > 0) png = canvas.toDataURL();
    } finally {
      for (const x of set) x.visible = true;
    }
    draw();
    const restored = compare(original, pixels(renderer.domElement));
    frame.controls[group] = { count: set.size, hidden, restored, png };
  }
  checkGL();
  return frame;
};
