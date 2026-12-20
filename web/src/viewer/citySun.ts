import * as THREE from 'three';

const FAR_SHADOW_RADIUS = 760;
const OVERLOOK_SHADOW_RADIUS = 2 * FAR_SHADOW_RADIUS;
const SUN_DISTANCE = 1000;
const SHADOW_FAR = 2100;

/** 跟随地面观察点的平行光阴影，只在相机移出整格或城市内容变化时重画。 */
export class CitySun {
  private light?: THREE.DirectionalLight;
  private direction = new THREE.Vector3();
  private center = new THREE.Vector3();
  private groundFocus = new THREE.Vector3();
  private right = new THREE.Vector3();
  private up = new THREE.Vector3();
  private last = -Infinity;

  get keyLight() {
    return this.light;
  }

  setLight(light: THREE.DirectionalLight | undefined) {
    if (this.light) this.light.shadow.dispose();
    this.light = light;
    this.last = -Infinity;
    if (!light) return;
    this.direction.copy(light.position).normalize();
    light.castShadow = true;
    const shadow = light.shadow;
    const basis = new THREE.Matrix4().lookAt(this.direction, new THREE.Vector3(), shadow.camera.up);
    this.right.setFromMatrixColumn(basis, 0);
    this.up.setFromMatrixColumn(basis, 1);
    Object.assign(shadow.camera, {
      left: -360,
      right: 360,
      top: 360,
      bottom: -360,
      near: 1,
      far: SHADOW_FAR,
    });
    shadow.camera.updateProjectionMatrix();
    shadow.mapSize.set(2048, 2048);
    shadow.bias = -0.0001;
    shadow.normalBias = 0.12;
    // Hardware PCF already interpolates four depths at each sample.
    shadow.radius = 0.5;
    shadow.autoUpdate = false;
  }

  update(
    renderer: THREE.WebGLRenderer,
    eye: THREE.Vector3,
    focus: THREE.Vector3,
    globe: boolean,
    movingCanopies?: readonly THREE.Box3[],
    groundY?: number,
    extraMapDetail = false,
    horizontalSlope = 0,
  ) {
    const light = this.light;
    renderer.shadowMap.enabled = !!light && !globe;
    if (!light || globe) return;
    const now = performance.now();
    const shadow = light.shadow;
    const orbitFocus = focus;
    const orbitDistance = eye.distanceTo(focus);
    const descent = eye.y - focus.y;
    // Orbit targets can lie in the air above a city. Fit the map to receivers
    // along the same sightline while leaving street and horizon views in place.
    if (groundY !== undefined && descent > 0 && focus.y > groundY) {
      const groundDistance = (orbitDistance * (eye.y - groundY)) / descent;
      const scale = Math.max(40, orbitDistance);
      const overhead = THREE.MathUtils.smoothstep(focus.y - groundY, scale * 0.4, scale * 0.8);
      const reach =
        1 - THREE.MathUtils.smoothstep(groundDistance, 2 * FAR_SHADOW_RADIUS, SHADOW_FAR);
      if (overhead * reach > 0) {
        const projection = ((focus.y - groundY) / descent) * overhead * reach;
        focus = this.groundFocus.subVectors(focus, eye).multiplyScalar(projection).add(focus);
      }
    }
    const distance = eye.distanceTo(focus);
    const previous = shadow.camera.right;
    // Only retain the resolution while tracking the same part of the city.
    const nearby =
      Number.isFinite(this.last) &&
      focus.distanceToSquared(light.target.position) <= previous * previous;
    const trackingRadius = nearby ? previous : 0;
    // 近处的立柱直径约 6 厘米，需要厘米级阴影采样。切换距离留有回差。
    // Long views across water include buildings well behind and beside the focus.
    // In a high cross-city view the frame can extend well past the ordinary bay map.
    // Cap its extent near street level, where a long sightline still needs fine sampling.
    const visibleHalfWidth =
      groundY === undefined ? 0 : Math.min(distance * horizontalSlope, (eye.y - groundY) * 4);
    const overview =
      visibleHalfWidth >
      FAR_SHADOW_RADIUS * (trackingRadius === OVERLOOK_SHADOW_RADIUS ? 0.9 : 1.1);
    const farRadius = overview ? OVERLOOK_SHADOW_RADIUS : FAR_SHADOW_RADIUS;
    const radius =
      distance < (trackingRadius === 40 ? 88 : 72)
        ? 40
        : distance < (trackingRadius === 112 ? 286 : 248)
          ? 112
          : distance < (trackingRadius === 360 ? 430 : 390)
            ? 360
            : farRadius;
    // Narrow rail shadows occupy a fraction of one texel across a 720 m span.
    // Use the existing sustained-detail tier on large canvases with room to draw them.
    const mapSize =
      extraMapDetail &&
      radius >= 360 &&
      renderer.domElement.width >= 3072 &&
      renderer.capabilities.maxTextureSize >= 4096
        ? 4096
        : 2048;
    const resized = shadow.mapSize.x !== mapSize;
    if (resized) {
      shadow.mapSize.set(mapSize, mapSize);
      shadow.map?.setSize(mapSize, mapSize);
    }
    if (radius >= 360) this.center.copy(focus);
    else {
      // Frame the walk and its subject together. Near a tier boundary reserve
      // enough space around the subject for its shadow and the snapped centre.
      const towardEye = Math.min(0.5, (radius * 0.8) / Math.max(1, distance));
      this.center.lerpVectors(focus, eye, towardEye);
    }
    const grid = radius / 15;
    if (focus !== orbitFocus) {
      // Keep elevated subjects in the shadow frustum when the projected ground
      // extends behind them. Leave one snap interval at the near subject.
      const shift = this.groundFocus.subVectors(this.center, orbitFocus);
      const extent = Math.max(Math.abs(shift.dot(this.right)), Math.abs(shift.dot(this.up)));
      if (extent > radius - grid) {
        this.center.copy(orbitFocus).addScaledVector(shift, (radius - grid) / extent);
      }
    }
    this.center.divideScalar(grid).round().multiplyScalar(grid);
    // 快速跟随时仍按粗格更新，但让固定物体总落在同一组阴影纹素上。
    const texelX = (2 * radius) / shadow.mapSize.x;
    const texelY = (2 * radius) / shadow.mapSize.y;
    const x = this.center.dot(this.right);
    const y = this.center.dot(this.up);
    this.center.addScaledVector(this.right, Math.round(x / texelX) * texelX - x);
    this.center.addScaledVector(this.up, Math.round(y / texelY) * texelY - y);
    if (!resized && previous === radius && this.center.equals(light.target.position)) {
      const age = now - this.last;
      if (age < 100) return;
      // The last drawn frustum still applies while the snapped light and its extent stay put.
      if (
        age < 1000 &&
        (radius > 112 || !movingCanopies?.some((box) => shadow.getFrustum().intersectsBox(box)))
      )
        return;
    }
    this.last = now;
    const extraDepth = Math.max(0, radius - FAR_SHADOW_RADIUS);
    if (previous !== radius) {
      Object.assign(shadow.camera, {
        left: -radius,
        right: radius,
        top: radius,
        bottom: -radius,
        far: SHADOW_FAR + 2 * extraDepth,
      });
      shadow.camera.updateProjectionMatrix();
    }
    // Keep nearby shadows attached to thin railings. At city scale a wider
    // normal offset keeps oblique, sunlit facades from sampling themselves.
    shadow.normalBias = texelX * (radius >= 360 ? 0.65 : 0.34);
    light.position
      .copy(this.direction)
      .multiplyScalar(SUN_DISTANCE + extraDepth)
      .add(this.center);
    light.target.position.copy(this.center);
    light.target.updateMatrixWorld();
    shadow.needsUpdate = true;
  }
}
