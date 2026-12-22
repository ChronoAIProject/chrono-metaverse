# #728 全场景独立视觉复审

第 349 版与独立编译候选在本次冻结资源和观察轨迹下相符。外部高清影像仍有回退。结论限于镜头实际覆盖的 WebGL 行为。

## 复跑

使用 web 锁定的依赖、本机 Chrome、项目根目录下的 `.scene-audit/{base.json,full-candidate.json,manifest.json}` 及清单所列文件。工作区已安装 web 依赖并有冻结缓存，可以直接执行最后两条命令。全新环境先安装依赖，并在允许读取公开地图来源时录取缓存。

```sh
npm ci --prefix web --no-audit --no-fund
node scenes/verify/full-visual.mjs --self-test --record
node scenes/verify/full-visual.mjs --self-test
node scenes/verify/full-visual.mjs
```

只有基线自测的 `--record` 可以读取所需公开瓦片。OneMap 和 OpenFreeMap 走原空间固定版本的公开 external 接口，不传凭据。仓库有对应文件的 references 请求使用本地副本，记录哈希。拒绝直播、外部网页及未登记来源。已有缓存按哈希复验。版本间须保留同一个 `.scene-audit/full-visual-tiles/index.json` 及对应文件，重新录取的外部数据可能变化。输出目录为 `.scene-audit/full-visual-self-test/` 和 `.scene-audit/full-visual/`，各含逐帧 PNG 与 `report.json`。只在本地保留缓存。来源包括 OneMap、Esri、OpenFreeMap、OpenMapTiles 和 OpenStreetMap 贡献者，许可及署名见快照。

## 覆盖审计

1. **P1 已覆盖，场景选择与地图。** 旧验收在 `scenes/verify/visual.mjs:65` 筛选实体、在 `scenes/verify/visual.mjs:73` 删除地图。新入口 `scenes/verify/full-visual-browser.mjs:73` 通过项目 loadScene 加载完整快照，保留地理环境与外部来源，采用 SceneView 扩展模式。模板交给实例展开，不单独绘制。按地图就绪、矢量图层、主画面、隐藏目标及恢复结果验证。每帧比较实际相机矩阵、投影、像素、调用数和三角形。
2. **P1 已覆盖，行为和故障。** 旧入口 `scenes/verify/visual-browser.mjs:132` 固定单一时刻。新测试在室内通过 Playwright 鼠标或 Chromium 触摸事件拖动并断言事件类型与矩阵变化，沿步道移动，检查临水同机位两时刻、跨湾远景和路面。仅在两帧都能看到水面的像素统计动画，要求 RGB 最大通道变化超过 4。自测在 `scenes/verify/full-visual.mjs:208` 对路灯模型注入本地 HTTP 503，必须出现一次模型加载失败。后续正常页面独立加载。隐藏场景内容、水面或地表后须出现差异，恢复和跨版本对照的 RGBA 差异须为零。
3. **P2 已覆盖，同轨迹开销。** `scenes/verify/full-visual-browser.mjs:323` 用原生 requestAnimationFrame 记录步行帧间隔，采样主线程提交时间和全帧绘制计数。截图、PNG 编码和瓦片等待在计时窗口外。沿用项目材质、色调映射、反射及阴影路径。关闭自适应超采样，固定 DPR 1 和绘制时钟。最初并行解码时，移动步道的单个像素有漂移。按下载队列顺序释放模型给 Three 后重放一致，未放宽像素判据。就绪耗时受顺序控制影响，不代表线上并发冷启动。
4. **P2 残余，外部服务。** `scenes/verify/full-visual.mjs:242` 核对 mapReady，表示可用影像覆盖，不能说明每个叶瓦片都达到目标分辨率。OneMap 的公开代理返回 404，继续使用实际可用的低层级影像。Wayback 同域跳转已记录。原路线未覆盖的南部码头和东部锚地已通过下方独立机位补测。待高清服务可用后，应以新缓存复测目标分辨率。

## 独立远景补测

在全量 SceneView 中用主相机分别对准南部码头和东部锚地。机位来自实际 3D Tiles 包围球和地理变换，见 `scenes/verify/full-visual-browser.mjs:180`。这是独立高空取景，不代表从原步道机位也能看到这些瓦片。

```sh
node scenes/verify/full-visual.mjs --distant --self-test --record
node scenes/verify/full-visual.mjs --distant --self-test
node scenes/verify/full-visual.mjs --distant
```

首条用于新环境录取，已有缓存直接执行后两条。远景索引在 `.scene-audit/full-visual-distant-tiles/index.json`，本次摘要为 `95ef3bb7…`。自测与正式输出分别位于 `.scene-audit/full-visual-distant-self-test/` 与 `.scene-audit/full-visual-distant/`。原路线的缓存索引和两份报告摘要均保持不变。

两条离线命令均通过。各目录下的 `report.json` 仍按 `runs[]` 区分设备和版本，每次运行有两个 `frames[]`，无步行 `motion`。按 `layers.credits[].entityId` 匹配对应目标，要求 `state=ready`、`loaded>0`、`visibleTiles>0`，仅隐藏该目标后须有超过 100 个像素的最大通道差超过 4。两版均实测每个目标加载 1 个模型、可见 1 个瓦片。移动端锚地海面镜头中，另一个远区建筑矢量层允许已就绪且有可见瓦片但建筑要素为零，原路线检查保持不变。

| 目标 | 仓库 GLB 摘要前缀 | 桌面隐藏变化像素 | 移动隐藏变化像素 | 恢复及候选差异 |
| --- | --- | ---: | ---: | ---: |
| bay.southern-container-terminals | ee950d82 | 84,603 | 30,873 | 0 |
| bay.eastern-anchorage | 8fddeb40 | 5,697 | 2,093 | 0 |

按 `runs[].requests` 对照远景索引，两个设备的基线和候选都读到了仓库实际索引与 GLB。原图位于报告同目录，文件名为 `设备-版本-区域.png`。每帧的 `negative`、`restored` 与 `diff` 分别记录目标隐藏、恢复与版本间的像素统计。

## 运行记录

- `node scenes/verify/full-visual.mjs --self-test` 通过，基线重复、目标移除、恢复和 503 故障断言生效。自测与正式运行的入口及瓦片索引摘要相同。
- `node scenes/verify/full-visual.mjs` 通过。基线 `93cc9e8e…`，独立候选 `e2663ddf…`，资源清单 `d55988c6…`，瓦片索引 `6ff457d1…`。765 条实体记录中有 764 个查看器实体和 1 个模板。638 项本地资源通过长度及 SHA-256 校验，浏览器请求 604 个不同哈希，加载 507 个模型实例。Chrome 159 使用 Apple M3 Ultra、Three r184。桌面 1280×720、移动模拟 390×844，各 8 帧，共 10,006,080 像素零差异，每帧负对照至少改变 11,932 像素。临水两时刻相隔 1 秒，桌面 386,381、移动 140,651 个共同水域像素发生变化。OneMap 回退请求数分别为 338 和 326。
- 同一正式命令中，Vite 验证入口构建用时 1.982 秒。步行预热 8 帧，按每秒 1.5 米采样 60 帧。下表均为毫秒，斜线左侧为基线，右侧为候选。短时观察未见帧间隔退化。

| 视口 | 网格构建 | 模型与贴图就绪 | 主线程 P95 | 帧间隔 P95 |
| --- | ---: | ---: | ---: | ---: |
| 桌面 | 127.4 / 123.6 | 4530.9 / 4097.9 | 14.0 / 14.0 | 16.7 / 16.7 |
| 移动模拟 | 119.8 / 114.3 | 4172.4 / 4251.9 | 10.9 / 8.4 | 16.7 / 16.7 |

- `npm test --prefix web -- sceneView.test.ts geographicMap.test.ts mapWater.test.ts mapReflection.test.ts vectorContentView.test.ts externalResource.test.ts` 通过 6 个测试文件、64 个用例。

未覆盖原始扫描模式、直播与 DOM 合成、全部锚点交互、真机、独立 GPU 计时或持续负载。全量加载不保证每个实体都入镜。复核差异时先对照报告中 inputs、tilesSha256 和 requests，再查帧的 layers、matrix、time、negative、restored、diff 与对应 PNG。
