import * as THREE from 'three';

/** 主帧已经按材质完成色调映射并编码为 sRGB。历史纹理的 alpha 留给对数深度。 */
export function createResolveMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    name: 'ViewerResolve',
    toneMapped: false,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    uniforms: {
      currentColor: { value: null },
      currentDepth: { value: null },
      history: { value: null },
      inverseProjection: { value: new THREE.Matrix4() },
      previousFromView: { value: new THREE.Matrix4() },
      logFar: { value: 1 },
      previousLogFar: { value: 1 },
      texelSize: { value: new THREE.Vector2() },
      jitterDelta: { value: new THREE.Vector2() },
      useHistory: { value: false },
      stationary: { value: false },
      useAO: { value: false },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform highp sampler2D currentColor, currentDepth, history;
      uniform mat4 inverseProjection, previousFromView;
      uniform float logFar, previousLogFar;
      uniform vec2 texelSize, jitterDelta;
      uniform bool useHistory, useAO, stationary;

      // 对应 r184 的 logdepthbuf_fragment：透视相机的裁剪空间 w 等于 -viewZ。
      vec3 positionAt(vec2 uv, float depth) {
        vec3 ray = (inverseProjection * vec4(uv * 2.0 - 1.0, 0.0, 1.0)).xyz;
        return ray * ((1.0 - exp2(depth * logFar)) / ray.z);
      }

      vec3 neighbor(vec2 offset) {
        vec2 uv = vUv + offset * texelSize;
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
          return vec3(0.0, 0.0, -exp2(logFar));
        }
        return positionAt(uv, textureLod(currentDepth, uv, 0.0).r);
      }

      // 选深度连续的一侧估算法线，避免椅背轮廓把远处地面的法线拉偏。
      vec3 tangentAt(vec3 p, vec2 axis) {
        vec3 a = neighbor(axis) - p;
        vec3 b = p - neighbor(-axis);
        return abs(a.z) < abs(b.z) ? a : b;
      }

      float visibility(vec3 p) {
        const float radius = 0.32;
        float pixel = -2.0 * p.z * inverseProjection[1][1] * texelSize.y;
        float span = min(radius / pixel, 32.0);
        if (span < 1.5) return 1.0;
        vec3 x = tangentAt(p, vec2(1.0, 0.0));
        vec3 y = tangentAt(p, vec2(0.0, 1.0));
        if (max(abs(x.z), abs(y.z)) > radius) return 1.0;
        vec3 normal = normalize(cross(x, y));
        // 三圈交错采样。固定方向避免只开环境遮蔽时引入逐帧噪点。
        const vec2 disk[12] = vec2[12](
          vec2(.13, 0), vec2(0, .13), vec2(-.13, 0), vec2(0, -.13),
          vec2(.28, .28), vec2(-.28, .28), vec2(-.28, -.28), vec2(.28, -.28),
          vec2(.75, .31), vec2(-.31, .75), vec2(-.75, -.31), vec2(.31, -.75)
        );
        float occlusion = 0.0;
        for (int i = 0; i < 12; i++) {
          vec3 delta = neighbor(round(disk[i] * span)) - p;
          float distanceToSample = max(length(delta), 0.001);
          float cosine = (dot(normal, delta) - 0.001) / distanceToSample;
          float falloff = 1.0 - smoothstep(0.0, radius, distanceToSample);
          occlusion += max(cosine - 0.08, 0.0) * falloff;
        }
        // 在显示空间限制接触暗化，避免场景已有遮蔽贴图的区域变黑。
        return 1.0 - min(0.23, occlusion * (0.76 / 12.0)) * smoothstep(1.5, 4.0, span);
      }

      vec3 temporal(vec3 p, vec3 color, float shade, bool sky) {
        vec4 clip = previousFromView * vec4(p, 1.0);
        if (!sky && (clip.w <= 0.0 || abs(clip.z) > clip.w)) return color;
        // 历史颜色存放在固定像素格上，去除两次投影抖动之差。
        vec2 oldUv = stationary ? vUv : 0.5 * clip.xy / clip.w + 0.5 - jitterDelta;
        if (any(lessThan(oldUv, vec2(0.0))) || any(greaterThan(oldUv, vec2(1.0)))) return color;
        float expected = sky ? 1.0 : log2(1.0 + clip.w) / previousLogFar;
        // 容忍半精度存储误差和约 1% 的视深变化。插值前逐点剔除遮挡面。
        float tolerance = max(0.0004, 0.015 * clip.w / ((1.0 + clip.w) * previousLogFar));
        vec2 pixel = oldUv / texelSize - 0.5;
        vec2 f = fract(pixel);
        ivec2 base = ivec2(floor(pixel));
        ivec2 last = textureSize(history, 0) - 1;
        vec3 sum = vec3(0.0);
        float weight = 0.0;
        for (int i = 0; i < 4; i++) {
          ivec2 offset = ivec2(i % 2, i / 2);
          vec4 old = texelFetch(history, clamp(base + offset, ivec2(0), last), 0);
          vec2 factors = mix(1.0 - f, f, vec2(offset));
          float w = factors.x * factors.y;
          if (old.a >= 0.0 && (old.a == 1.0) == sky && abs(old.a - expected) <= tolerance) {
            sum += old.rgb * w;
            weight += w;
          }
        }
        float pixelsMoved = length((oldUv - vUv) / texelSize);
        bool crossedEdge = weight < 0.05;
        if (crossedEdge) {
          // 静止时，抖动可交替命中轮廓两侧。只在当前四邻域仍有同一
          // 深度层时接受该像素的历史，镜头移动或整片露出时直接拒绝。
          if (pixelsMoved > 0.08) return color;
          vec4 prior = textureLod(history, vUv, 0.0);
          if (prior.a < 0.0 || (prior.a >= 1.0 && !stationary)) return color;
          float oldZ = exp2(prior.a * previousLogFar) - 1.0;
          bool nearby = false;
          for (int i = 0; i < 4; i++) {
            vec2 axis = i < 2 ? vec2(1, 0) : vec2(0, 1);
            vec3 point = neighbor(i % 2 == 0 ? axis : -axis);
            if (abs(oldZ + point.z) < 0.02 * oldZ) nearby = true;
          }
          if (!nearby) return color;
          sum = prior.rgb;
          weight = 1.0;
        }

        // 当前十字邻域限定历史色，风吹树叶、视频和水面变化时降低历史权重。
        vec3 low = color;
        vec3 high = color;
        for (int i = 0; i < 4; i++) {
          vec2 axis = i < 2 ? vec2(texelSize.x, 0.0) : vec2(0.0, texelSize.y);
          vec2 uv = vUv + (i % 2 == 0 ? axis : -axis);
          vec3 c = textureLod(currentColor, uv, 0.0).rgb * shade;
          low = min(low, c);
          high = max(high, c);
        }
        vec3 old = sum / weight;
        float change = smoothstep(0.23, 0.80, length(old - color));
        float motion = smoothstep(1.0, 24.0, pixelsMoved);
        float blend = weight * mix(0.90, 0.28, max(change * ((crossedEdge || sky) ? 0.15 : 1.0), motion));
        return mix(color, clamp(old, low, high), blend);
      }

      void main() {
        vec4 source = texture2D(currentColor, vUv);
        float depth = texture2D(currentDepth, vUv).r;
        // 天空无几何深度。仅对静止镜头下与几何轮廓交界的天空像素平滑覆盖率。
        vec3 color = source.rgb;
        bool opaque = source.a >= 0.999;
        bool sky = depth >= 1.0;
        if (sky && opaque && stationary && useHistory) {
          bool edge = false;
          for (int i = 0; i < 4; i++) {
            vec2 axis = i < 2 ? vec2(texelSize.x, 0.0) : vec2(0.0, texelSize.y);
            if (textureLod(currentDepth, vUv + (i % 2 == 0 ? axis : -axis), 0.0).r < 1.0) edge = true;
          }
          if (edge) color = temporal(positionAt(vUv, depth), color, 1.0, true);
        } else if (!sky && opaque) {
          vec3 p = positionAt(vUv, depth);
          float shade = useAO ? visibility(p) : 1.0;
          color *= shade;
          if (useHistory) color = temporal(p, color, shade, false);
        }
        // 半透明或直播挖空像素没有可靠的表面深度，下一帧同样不得复用。
        gl_FragColor = vec4(color, opaque ? depth : -1.0);
      }
    `,
  });
}
