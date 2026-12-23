# 从 Blender 到网页的浮尔顿路试段

[父工单 #737](https://github.com/ChronoAIProject/chrono-metaverse/issues/737) 以第 349 版上的上一轮外景预览 `4fd88be4` 为输入。街侧测绘模型有一段深色空墙，人行道的遮蔽过强，树冠和草带缺少近看时的细节。此次选择浮尔顿路约 143 米的街段，在浏览器中以同机位检验 Blender 处理后的 GLB。保留已有建筑轮廓、照片、临水侧及空间布局。缺少临街实测资料的门窗、入口、花槽、树形和接缝均为设计估算。

## 交付与约束

| 对象 | 加工方式 | 进入网页的内容 |
| --- | --- | --- |
| 沿街立面 #742 | [配置](front.v1.json) 选出原测绘模型 18 段下沿。按轮廓补 89 个开间、6 处门廊、12 个种植槽。以 Blender BMesh 给 686 件石材、金属和遮阳构件的 2744 条棱做倒角。Blender BVH 计算 726144 条局部遮挡射线 | 在原 GLB 追加一个网格，增加 15224 个三角形，烘入顶点色。8 个位置各 3 张上轮画面组成玻璃反射图集，使用网页原有的视差采样，极区近似。旧节点、材质、图像和缓冲前缀逐项复核后保留原遮蔽绑定 |
| [街树 #738](trees.md) | 保持 14 株树位。Blender 弯曲并重算法线，按 24 方向估计天光 | 442 个新增短叶簇，保留风向、贴图和原有裁切 |
| [车道、步道 #739](verge.md) | Blender 制作落叶折痕和石缝截面，保留原有标线、树穴、贴图坐标和遮蔽图 | 六块草岛共 360 片落叶。路缘截面烘进底色和法线，人行道降低遮蔽强度 |
| 远楼 #740 | 流式楼群由网页按楼宽、层高和距离绘制，不随街段 GLB 打包 | 日间环境同时设置 `cityFinishes=1` 与 `streetDetail=1` 才启用。全息和旧数据沿用原样，保持原顶点布局与纹理采样次数 |
| 网页检查 #741 | 项目 SceneView 加载两版 765 条记录、507 个模型实例，隐藏构件再恢复，走相同的路线 | [静帧和录像](../render.mjs) 使用受控相机与时钟。[漫游](walk-browser.mjs) 实时绘制，按键和触摸交给项目相机 |

Blender 在生成阶段实际处理几何、法线和遮挡。网页使用这些数据直接封装的四份 GLB。后续生成的 `Street.blend` 供编辑和回读。Blender 导入时会合并旧测绘模型 1905 个重复三角形，网页沿用旧索引。网页中环境反射、风动和大气效果依赖项目渲染器。

## 本地回放

从仓库根目录运行。准备好[上一轮](../README.md)的已校验本机输入和静态资源、Node 26、已构建的 SDK、web 依赖、本机 Chrome、ffmpeg 与 uv。脚本按 PEP 723 声明安装 Python 依赖，调用 Blender 4.5.17 LTS 的官方 bpy。输入摘要不匹配时先恢复对应版本的档案和映射。

```sh
node scenes/verify/baseline.mjs --check
node tools/city-finishes/render.mjs base --street --probes
uv run --script tools/city-finishes/street/front.py
uv run --script tools/city-finishes/street/trees.py
uv run --script tools/city-finishes/street/verge.py --repeat
node tools/city-finishes/street/build.mjs
uv run --script tools/city-finishes/blender.py --street
python3 tools/city-finishes/package.py --street
node tools/city-finishes/render.mjs base --street
node tools/city-finishes/render.mjs upgraded --street
node tools/city-finishes/render.mjs base --street --movie
node tools/city-finishes/render.mjs upgraded --street --movie
node tools/city-finishes/render.mjs upgraded --street --controls
node tools/city-finishes/render.mjs base --street --perf
node tools/city-finishes/render.mjs upgraded --street --perf
node tools/city-finishes/street/walk.mjs
uv run --script tools/city-finishes/street/gallery.py
python3 -m http.server 8765 --bind 127.0.0.1 --directory .scene-audit
```

网页地址为 `http://127.0.0.1:8765/street/`。漫游入口在 `walk/`，可用 `#shop`、`#arcade` 和 `#neighbours` 等机位。拖动转向，WASD 移动，Q 和 E 升降。浏览器只从服务所在的本机读取快照和已录制资源。离线展示保留文本署名，停用外部直播及图标。漫游时的自由机位可能超出已缓存影像范围，OneMap 部分瓦片返回 404，沿用现有回退。

复验默认读取 `.scene-audit/street/replay-tiles` 的冻结索引。首次无缓存时可复制上一轮的 replay-tiles 至新目录，并在需要录制的命令追加 `--record` 从白名单公开图源补录。先补齐再计时。用 `--fault` 注入 Wayback 503，用 `--mobile` 切换模拟移动画幅。两种模式的图层需求可能与桌面不同。静帧、路线和探针来自版本化配置。外部图源和浏览器版本变化会影响重建结果。

```sh
uv run --script tools/city-finishes/street/front_test.py -v
uv run --script tools/city-finishes/street/trees_test.py -v
uv run --script tools/city-finishes/street/verge_test.py -v
node --test tools/city-finishes/build.test.mjs tools/city-finishes/street/build.test.mjs
node tools/city-finishes/street/preview.test.mjs
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web test -- --maxWorkers=3
npm --prefix web run build
```

## 变更与回退

- 输入 `e02485e382d1273f90c28710b8b48b661d7d255ca59333a481bee2a5ead8df8f`。本机本轮快照为 `3fc9573054dfb6b732a928645e6288c5871ea9a49e32887cbc9036bbf35b92d3`。保留 seq 349 供回放，未创建线上修订。
- `summary.json` 记录四个模型的来源和新摘要，总计 9438072 → 12094316 字节。集成器拒绝缺件、重复、摘要不符、越界、错误 Blender 版本及缺失处理记录。SDK 验证每个模型、空间权限和所有历史实体哈希。
- `delta.json` 有五项变更及其逆操作。使用 SDK 在内存预演，重放为零操作，回退逐字段等于上一轮。恢复第 349 版还需撤销上一轮的增量。只关闭环境开关会保留四件 GLB。碰到人工变更先停止并核对对应实体。
- `Fullerton.zip` 包含四个模型、配方、报告与增量，依赖上一轮数据和对应渲染代码。包不含地图缓存。工程和材质库中使用「来源与许可.json」记录来源。各图源许可独立，本地验证不授予再分发权。

## 验收记录

- [x] [threejs-materials](https://github.com/CloudAI-X/threejs-skills/tree/main/skills/threejs-materials) 复建与异常输入。立面 4 项、街树 7 项、地面 9 项。包括原网格字节、接缝、裁切、倒角法线、异常配置、范围和复建。
- [x] [threejs-materials](https://github.com/CloudAI-X/threejs-skills/tree/main/skills/threejs-materials) 工程回读。街段共 16 个网格、22 个材质和 38 张打包图像。两版共 9 项集成测试通过。四个 GLB 均由浏览器实载并复核摘要。
- [x] [threejs-shaders](https://github.com/CloudAI-X/threejs-skills/tree/main/skills/threejs-shaders) 前端类型检查、ESLint、85 个测试文件共 904 项及生产构建通过。开关路径覆盖旧版、全息、日间版本组合。
- [x] [threejs-performance](https://github.com/CloudAI-X/threejs-skills/tree/main/skills/threejs-performance) 桌面 10 组 1280 × 720 对照。隐藏临街玻璃时橱窗机位有 244139 像素变化超过 4 色阶。树、路、楼和玻璃四组在四个机位均可恢复，恢复差异为零。288 帧、24 fps 的四段路线各版 12 秒。Chrome 桌面 1440 × 950 和模拟移动 390 × 844 验证了切换、拖动、录像解码、工程下载与漫游交互。

独立性能复验使用 Chrome、Three r184 和 Apple M3 Ultra。先补全移动缓存，再冻结资源。双端、两版、四条路线各 120 帧，共 1920 帧。浏览器帧间隔 P95 在 16.7–16.8 毫秒，平均约 60 fps。下表给出同轨迹的主线程 P95 毫秒，每格按上轮 → 本轮列出。

| 设备 | 浮尔顿路 | 滨水步道 | 外街 | 远楼 |
| --- | ---: | ---: | ---: | ---: |
| 桌面 | 17.3 → 16.7 | 16.2 → 16.4 | 5.7 → 5.5 | 4.4 → 4.5 |
| 模拟手机 | 10.4 → 11.3 | 10.5 → 10.8 | 4.9 → 5.0 | 4.1 → 4.2 |

街道机位的绘制调用 P95 在两端均增加 17，路线末纹理对象增加 5，几何对象增加 9。首轮未补齐缓存的桌面数据曾达到 18.3 毫秒。短程测量有波动，不能据此认定提速。未覆盖独立 GPU 耗时、真机、长时间发热和动态直播。

## 独立复验

[复验脚本](review/run.mjs) 与生成器分开校验四个模型及版本。先用完整的快照摘要选定输入，按上轮机位回放。保留上一轮六个静帧作为取景参考，不用本轮截图充当参考。复验器写入 `.scene-audit/street/review/`，执行前保留需归档的旧报告。

```sh
node --test tools/city-finishes/street/review/check-pixels.mjs
node tools/city-finishes/street/review/run.mjs 3fc9573054dfb6b732a928645e6288c5871ea9a49e32887cbc9036bbf35b92d3
node tools/city-finishes/street/review/verify.mjs all
```

如需首次录制，给 `run.mjs` 追加 `--record`。遇到未冻结的移动瓦片，可对失败报告执行 `node tools/city-finishes/street/review/record-missing.mjs perf`，替换末尾模式名即可针对 visual 或 fault 报告补齐。只有指定录制时才会向公开图源发起只读请求。完成录制后用同一份缓存离线复测。生成对照页前也应从同一冻结索引重拍两版静帧和录像。

- [x] [threejs-performance](https://github.com/CloudAI-X/threejs-skills/tree/main/skills/threejs-performance) 双端每版 6 个机位。独立复验 253 张 PNG，合计 288 次分组隐藏与还原，恢复和独立重放均为零差异。Wayback 503 每版分别注入桌面 234 次、模拟移动 209 次，Clarity 与上级瓦片可用。移动滨水机位无通道变化超过 8 的像素，两个画幅的树穴和移动端落叶单独隐藏时可见变化均不超过 100 像素。
