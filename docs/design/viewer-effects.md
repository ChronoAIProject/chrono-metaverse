# 查看器时间抗锯齿与环境遮蔽

跟踪 [#751](https://github.com/ChronoAIProject/chrono-metaverse/issues/751)。基于 dev 的 1e4f4474，Three.js 固定为 r184。

## 需求与根因

在相同位置比较庭院树影、门框细杆、藤编孔洞与接触阴影。用户可以在空间、组合和草稿预览中分别开启时间抗锯齿（TAA）和屏幕空间环境遮蔽（SSAO），切换时保留镜头和时间线。配置仅属于当前页面，不写回空间，不改变分享链接。两项默认关闭。

[七模型对照](../../web/experiments/filament/README.md)显示增强模式有可见收益和代价。原先画布多重采样（MSAA）覆盖几何边缘，无法稳定覆盖随像素移动的细纹和裁剪贴图。已有烘焙遮蔽只描述特定资产，自由摆放物体的相互遮挡仍需动态估计。玻璃、阴影滤波和色调映射存在引擎间差异，不能用 Filament 的帧耗或画面替代新管线验收。本次保持 Three.js、场景资产和接口不变，不切换引擎、不引入全局照明或发布环境变更。

## 从完成目标倒推

| 完成目标与先决条件 | GitHub | 外部专业技能 | 验收依据 |
| --- | --- | --- | --- |
| 可交付的代码、原图、故障与性能证据依赖下面三个实现项 | [#756](https://github.com/ChronoAIProject/chrono-metaverse/issues/756) | threejs-performance | 浏览器、单测、四档计时与回退 |
| 可以试用且随时能回到原画面 | [#753](https://github.com/ChronoAIProject/chrono-metaverse/issues/753) | frontend-design | 三入口、键盘、窄屏、降级提示 |
| 正确处理相机、反射、材质和生命周期 | [#754](https://github.com/ChronoAIProject/chrono-metaverse/issues/754) | threejs-materials | 主视图分流、投影还原、释放与恢复 |
| 同一深度支持接触阴影及时间累积 | [#755](https://github.com/ChronoAIProject/chrono-metaverse/issues/755) | threejs-shaders | 平面、遮挡边、切镜、历史拒绝 |
| 确定需求、资源边界、基线与接口，先于实现 | [#752](https://github.com/ChronoAIProject/chrono-metaverse/issues/752) | threejs-performance | 本文与父子 Issue 清单 |

执行顺序为 752 → 753、754、755 并行 → 756 → 751。问题在共享入口解决，避免按场景编号特判。每个 Issue 的检查项单独列明执行技能，完成后登记证据和提交。

## 架构和数据流

1. 页面将两个布尔值交给 Viewer，经 SceneView.setRenderEffects 更新。SceneView 拥有与 WebGLRenderer 同寿命的管线。关闭时直接调用原有渲染且不分配后处理目标。故障经 onEffectsFallback 返回完整中文提示，设为 null 时清除。
2. SceneView.frame 在世界矩阵更新后提交主画面。依旧只绘制一次场景几何，不另画法线或深度场景。反射的内部绘制保留。显式区分主画面的离屏目标与镜像或拾取目标。镜像不能再由目标是否为空判断。地板反射缓存使用稳定投影，避免仅因抖动刷新。直播、标签、点选和下帧相机控制均使用原投影。
3. 主目标存储屏幕编码的 RGBA8 及深度纹理。r184 的普通离屏目标会关闭逐材质色调映射，若最后统一映射还会改变 unlit、地图和视频。将 r184 识别显示目标的标记隔离到一个适配类，指定 RGBA8 内部格式与 sRGB 输出，延续默认帧缓冲的着色与混合，不开启 XR 会话。升级 Three.js 时必须复核颜色、透明度和镜像测试。
4. 与 r184 的透视对数深度匹配，正视距为 2 的 (depth × log2(far + 1)) 次方减 1。用投影逆矩阵还原视空间位置。SSAO 按米制半径在有限像素内估算接触处遮蔽，排除背景和跨远距离采样。效果应用于已着色结果，避免在材质或场景资产里二次写入遮蔽。
5. TAA 以像素为单位对投影做八个均值为零的循环偏移。将当前视空间经前一帧的投影、视图和当前相机世界变换重投影，校正两帧抖动差。拒绝越界和不一致的深度，对历史颜色做局部限幅。轮廓因抖动交替命中两层表面时，仅在位移不足 0.08 像素且当前四邻域仍能找到上一层深度时保留该历史。天空只在相机静止且贴近几何边缘时参与累积，不参与遮蔽。使用两个 RGBA16F 目标交替保存 RGB 与对数深度，半透明区域用负值标识为不可复用。最终全屏输出取当前主画面的 alpha，不混入存深度的通道。无逐物体速度缓冲，快速动画、透明表面或离开屏幕的遮挡物仍有局限。
6. 内容替换、剖切、视角跳变、模式切换、帧间隔达到 250 毫秒、上下文恢复和尺寸变化后不读旧历史。按实际绘制缓冲尺寸兼容动态像素比。根据亮背景轮廓的[对照结果](../../web/experiments/filament/effects.md)，TAA 和 SSAO 均尽量沿用画布 MSAA，最多 4 倍。关闭、换尺寸、失去上下文或卸载时释放归属本管线的目标和材质，外部贴图、相机和场景由原所有者管理。

## 风险、回退与验收门槛

- 关闭路径额外目标为零。TAA 或组合模式每像素约 24 字节，单开 SSAO 约 16 字节。多重采样附件另加最多 32 字节/像素。超过 128 MiB 附件预算时改用单采样，仍超预算时恢复原画面。该预算不含驱动缓存和场景本身。半浮点颜色附件缺失、缓冲区不完整或后处理失败时恢复原画面，禁止逐帧重试分配。用户可关闭重开重试，尺寸变化或上下文恢复后重新判定。原场景自身错误仍应暴露。
- 验证四种组合与关闭复位，主视图保持相机、剖切、标签、色彩、直播透明度和反射；模拟能力缺失、资源失败和上下文丢失恢复。空白背景不能被环境遮蔽污染，深度断层不能复用前景，切镜不得遗留上一视角，静止细节相对高分辨率参考应有可量化改善。验证菜单与降级提示，并检查窄屏。
- 在 M3 Ultra、Chrome、1280 × 720、相同七模型和路线下，每档先预热 30 帧再取 180 帧，至少 170 个有效 GPU 样本，P95 小于 8 ms，平均帧率至少 50 FPS。记录帧间隔、附加资源和测试环境。这个范围只约束该测试样本，不用于推断整城或手机性能。补充真实查看器浏览器检查和项目构建、类型、格式与相关回归。未达标须修复复测或保留未完成项。

## 本地验收记录

2026-12-27，macOS、Apple M3 Ultra、Chrome 159.0.8154.113。下列结果用于验收开发分支。合并和发布另按仓库流程执行。

- [x] `threejs-performance` [#752](https://github.com/ChronoAIProject/chrono-metaverse/issues/752) 已记录两种引擎的差异、倒推路线、共享渲染入口、资源归属和回退条件。
- [x] `frontend-design` [#753](https://github.com/ChronoAIProject/chrono-metaverse/issues/753) [组件测试](../../web/src/space/RenderEffects.test.tsx)检查键盘、焦点、四种配置和查看器复用。硬件 WebGL 测试覆盖三入口、四种宽度、正常及屏蔽浮点扩展，共 24 组。[布局记录](viewer-effects/layout.json)的 page 0、1、2 分别代表空间、组合和预览，rect 为设置面板，box 为收起后的回退提示。窄屏使用触控仿真。
- [x] `threejs-materials` [#754](https://github.com/ChronoAIProject/chrono-metaverse/issues/754) [管线测试](../../web/src/viewer/renderEffects.test.ts)验证预算、尺寸、切镜、长帧、投影还原和释放。地图倒影、泳池、抛光地板通过主目标与嵌套目标测试。故障覆盖扩展缺失、附件不完整、合成异常、着色器链接失败和上下文丢失恢复。场景自身异常继续上报。
- [x] `threejs-shaders` [#755](https://github.com/ChronoAIProject/chrono-metaverse/issues/755) [WebGL 像素读回](../../web/e2e/effectShader.pw.ts)检查深度还原、平面、接触与分离、遮挡、历史限幅、半透明、亮背景轮廓和相机运动。[四档实测](../../web/experiments/filament/effects.md)中，藤椅机位全幅、椅背和亮背景区域的八相位亮度误差分别降低 14.0%、26.1% 和 7.1%。
- [x] `threejs-performance` [#756](https://github.com/ChronoAIProject/chrono-metaverse/issues/756) 918 项单测与组件测试、62 项浏览器测试通过。[真实查看器用例](../../web/e2e/viewer.pw.ts)检查灯箱、画布复用、锚点、点选、缩放、剖切及直播挖空，并通过 WEBGL_lose_context 触发真实事件，恢复后检查画面与开关。七模型路线每档 180 个有效 GPU 样本，双开 P95 1.116 ms，60 FPS。切镜、关闭和纯背景对照通过，关闭后资源计数恢复。

### 界面证据

[空间双开](viewer-effects/settings.jpg) · [组合 360 像素](viewer-effects/universe.jpg) · [预览 390 像素](viewer-effects/preview.jpg) · [故障回退 320 像素](viewer-effects/fallback.jpg)

### 复现

进入 `web/` 安装锁定依赖。Playwright 套件使用 SwiftShader，硬件计时走独立 Chrome 进程。浏览器路径按本机安装位置设置。复现 Filament 原实验需要其官方 Web 包，首次运行会自动下载并校验，主查看器和四档验收均可独立运行。

```sh
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
METAVERSE_E2E_BROWSER_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run e2e
CHROME_CHANNEL=chrome node --experimental-strip-types build/studioSmoke.ts
npm run test:effects
npm run test:filament -- --visual
node_modules/.bin/tsc -p experiments/filament/tsconfig.json
```

上列命令、场景隔离检查均通过。工作室另检查三种窗口尺寸。四档原始 PNG 和逐档记录由脚本生成到 `web/test-results/filament/effects/`。[逐帧数据](../../web/experiments/filament/effects-results.json)及[对照图](../../web/experiments/filament/effects.jpg)随提交保留。数字仅覆盖所测硬件与七个模型，未测试完整城市的持续帧率或手机真机的内存压力。
