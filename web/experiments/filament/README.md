# 滨海湾露台渲染对照

查看器内实现的后续验证见 [Three.js 时间抗锯齿与环境遮蔽验收](effects.md)。

建议保留 Three.js，先在查看器内验证时间抗锯齿（TAA）。在这段露台漫游中，Filament 单开 TAA 时细杆和藤椅边缘较平滑，GPU 耗时与 Three.js 接近。再加屏幕空间环境遮蔽（SSAO），柱脚和铺装交界的阴影更深，GPU 时间也增加。玻璃门在 Filament 里偏蓝，透过门看室内家具更吃力。

![左侧为 Three.js，右侧为开启 SSAO 和 TAA 的 Filament。由上至下是庭院、藤椅和玻璃门。](comparison.jpg)

## 复现

在 `web/` 下运行。需要仓库内的滨海湾资源、Node、curl、tar 和支持 WebGL 2 的浏览器。首次运行从 [Google Filament 1.82.0 发布页](https://github.com/google/filament/releases/tag/v1.82.0) 下载 Web 压缩包并校验 SHA-256，缓存到 node_modules。主查看器的构建和启动不依赖该下载。

```sh
npm ci
npm run dev:filament
```

打开 [本地对照页](http://127.0.0.1:4327/)。拖动中线或按左右方向键比较，也可以点击引擎名称查看全幅。切换三个机位或播放 6 秒漫游。右侧的环境遮蔽和时间抗锯齿可独立切换。关闭 TAA 时请求 4× MSAA。

```sh
npm run test:filament
npm run test:filament -- --timing --reverse
npm run test:filament -- --visual
npx tsc -p experiments/filament/tsconfig.json
```

测试默认使用本机 Chrome，可用 `CHROME_CHANNEL` 选择 Playwright 支持的已安装浏览器通道。第一条命令检查画面、切换、漫游和窄屏布局，再分开测五种配置。第二条以相反顺序只跑性能测试，第三条只跑画面检查。每次覆盖 `web/test-results/filament/` 下同名 PNG、JPG 和 JSON，保留多轮数据时需分目录保存。运行实验或测试后才有独立类型检查使用的官方声明文件。

## 2026-12-27 本机实测

Chrome 159.0.8154.113 无头模式，Apple M3 Ultra，ANGLE Metal，WebGL 2，1280 × 720。三轮各配置均为 60 FPS，帧间隔 P95 为 16.7–16.8 ms，未跳帧。帧率受显示刷新限制。表中时间单位为毫秒，列出三轮统计值的中位数。内存列给出两轮有效采样的范围，首轮未能关联内存记录。

| 配置                   | GPU 中位 | GPU P95 | 模型就绪后初始化 | 本地首帧 | ANGLE 增量 (MiB) |
| ---------------------- | -------: | ------: | ---------------: | -------: | ---------------: |
| Three.js r184 · MSAA   |     0.70 |    0.94 |              353 |      449 |          159–160 |
| Filament · MSAA        |     0.83 |    1.07 |              465 |      528 |          167–170 |
| Filament · MSAA + SSAO |     1.48 |    1.90 |              469 |      541 |          172–173 |
| Filament · TAA         |     0.74 |    1.13 |              460 |      524 |          137–140 |
| Filament · TAA + SSAO  |     1.03 |    1.28 |              471 |      544 |          142–146 |

- 每个配置使用新的 Chrome 进程，单独绘制。预热 30 帧后，沿相同路线依次采样 180 个相机位置。路径约 7 米，眼高 1.68 米，垂直视场角 43°。交互播放用 6 秒，计时测试每次浏览器刷新前进一个位置，60 Hz 下约 3 秒。
- 逐帧使用 `EXT_disjoint_timer_query_webgl2`。每种配置每轮得到 180 个有效 GPU 样本。内存来自 Chrome 图形进程的 `gpu/angle` 分配量，减去空白页基线，可能包括驱动缓存。它无法代表独占显存或峰值。
- 首帧用首次绘制后的下一个动画帧回调估算。初始化从 GLB 字节就绪开始，包含模型解码、材质准备及 Filament JS 和 WASM 加载。本地首帧还包含 Vite 页面、通用 Three.js 光照模块和模型读取时间。部署后网络开销另计。
- 场景取自 [One Fullerton](../../../scenes/marina-bay/README.md) 的 7 个 GLB，共 114,601 个三角形，约 14.9 MiB。双方复用 [查看器日光计算](../../src/viewer/lighting.ts)、滨水天空的球谐系数、2048 阴影图和相机位姿。Three.js 用查看器的 ACES Filmic 和曝光 1.05，Filament 用 ACES Legacy 和直接曝光参数 1。两者阴影取景、滤波、透明混合和色调映射仍有差别。比较 SSAO 或 TAA 时宜在 Filament 同一机位切换。
- 这是独立的 GLB 实验。主查看器的玻璃反射探针、地面和水面着色器、地图流式加载与城市级细节切换均未接入。远处可见局部模型的边界。结果只适用于这台设备和这段场景。

模型与图像来源包括 Map Data © 2026 SLA / OneMap、Poly Haven（CC0）及 Андрей Бобровский 的 [Singapore - panoramio (109)](<https://commons.wikimedia.org/wiki/File:Singapore_-_panoramio_(109).jpg>)（2014，入口纹理经裁切、透视校正与调光，[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)）。各物件来源见 [街景构建清单](../../../scenes/marina-bay/build/streetscape.json) 和 [建筑清单](../../../scenes/marina-bay/build/onemap-entities.json)。
