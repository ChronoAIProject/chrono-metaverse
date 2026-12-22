# 滨海湾外景材质包

这是 #731 的本地可逆预览，面向第 349 版、代码基线 `64e813b7`。目标是让行人视角的树叶、路面与高空的建筑在同一场景中保持层次。原作者场景和线上空间不变。对照页读取两次网页回放的同机位静帧与逐帧录像。

## 数据与渲染

| 输入问题 | 落点 | 约束 |
|---|---|---|
| 近景枝叶和树皮缺表面起伏，树冠剪影容易发亮 | [植被配方](vegetation.v1.json)、[烘焙流程](vegetation.md)、`cityFinishes.ts` | 按槽区分叶、皮、棕榈和实测冠层。保护 UV、透明裁切、顶点色、已有法线和 AO |
| 路面材质不完整，试铺只覆盖一段 | [地面配方](ground.v1.json)、[烘焙流程](ground.md)、`margins.py` | 从原道路外轮廓扣除已铺装面与绿岛。路缘宽度和微表面为估计值 |
| 外部遮蔽图指向旧模型 | `occlusion.py`、`build.mjs` | 对照源模型的节点变换及目标槽所有三角形的顶点和 UV 多重集。碰到差异、无法核对或已有内嵌 AO 时拒绝改绑 |
| 部分实景贴图粗糙度为零，纯调色样式屏蔽日光效果 | `environmentView.ts`、`sceneView.ts`、`cityFinishes.ts` | 按空间、背景、样式、材质槽隔离。保留照片，仅在指定的不透明非金属面上按亮度、方向和天空估计反光 |
| 流式楼群缺少立面与屋顶分区 | `cityLayout.ts`、`vectorContentView.ts`、`mapFacade.ts` | 每顶点增加 4 字节，按楼层、面宽、距离和屏幕导数控制窗墙、裙楼、屋顶和反射。保留局部探针。全息与未启用环境不分配该布局 |
| 高级别航片部分缺失 | [版本配置](edition.json) | 扩大第一个 Wayback 图源的区域并从 14 级取样。保留原 URL、OneMap 和 Clarity 回退。外部图源有独立许可和可用性限制 |

从环境实体 `props.cityFinishes = 1` 读取版本。材质名称、局部配色、贴图预算和取景位置保存在 JSON。模型文件路径和图源地址均由数据提供。历史素材保持只读。网页版使用制成的 GLB、着色器和原场景。Blender 用于将制成的网格、材质节点和图像组织为可编辑工程和资产库，未把导入时重整的网格回写给网页。

## 构建与回滚

从仓库根目录执行。使用 Node 26、已构建的 TypeScript SDK、已安装依赖的 web、uv 及 Python 3.12。Blender 步骤使用 Python 3.11 的官方 bpy 4.5.17。完整输入按[资源基线](../../scenes/verify/baseline.md)准备。仅有作者目录无法还原没有入库的贴图。

```sh
node scenes/verify/baseline.mjs --check
uv run --script tools/city-finishes/vegetation.py
uv run --script tools/city-finishes/ground.py --repeat
uv run --script tools/city-finishes/margins.py
python3 tools/city-finishes/occlusion.py
node tools/city-finishes/build.mjs
uv run --script tools/city-finishes/vegetation_test.py
uv run --script tools/city-finishes/ground_test.py
node --test tools/city-finishes/build.test.mjs
uv run --script tools/city-finishes/blender.py
python3 tools/city-finishes/package.py
```

输出目录为 `.scene-audit/upgrade/`。以 `summary.json` 记录的输入、输出及模型摘要为准。`files.json` 是本机映射。`candidate.json` 保留基线版本号供本地加载，不能当成已经发布的修订。构建只对 `exteriorRules()` 覆盖的实体生成修改，保护越界楼体与独立看台。SDK 检查模型大小、图像、三角形、范围、地块权限和实体哈希。未改动记录沿用原服务端摘要。

`delta.json` 含正向变更和逆序撤销。重放前验证版本、资源、原值与权限。通过 `planChanges` 做逐字段合并，遇到同字段人工编辑时停止。使用 `rollback` 核对每条当前记录仍等于应用后的值，撤销后逐字段核对基线。只关掉环境标记不会撤掉 GLB、影像范围和遮蔽绑定。预览可直接选择原始输入回放。工具不提供线上写操作。

- `Street.blend` 包含浮尔顿车道、人行道和树列。打开 `City.blend` 可按实体集合编辑全部 119 件改造模型。
- `Materials.blend` 是独立资产库。使用文件追加或资产浏览器选择材质。打开时显示空场景属正常。授权说明保存在文本块「来源与许可.json」。
- `Marina-Bay.zip` 提供派生 GLB、变更、来源与配置，依赖原场景和配套渲染代码。压缩包没有第三方地图缓存。勿把本地查看权限当成再分发授权。

## 浏览器验收

使用 Chrome 和 FFmpeg。首次录制在相应命令末尾添加 `--record`，只从允许的图源补齐本地 `replay-tiles`。新图源响应可能变化。去掉该选项执行离线回放。独立基线和旧试铺的缓存保持不动。

```sh
node tools/city-finishes/render.mjs base
node tools/city-finishes/render.mjs upgraded
node tools/city-finishes/render.mjs base --movie
node tools/city-finishes/render.mjs upgraded --movie
node tools/city-finishes/render.mjs upgraded --fault
node tools/city-finishes/render.mjs upgraded --controls
node tools/city-finishes/render.mjs upgraded --controls --mobile
node tools/city-finishes/render.mjs base --perf
node tools/city-finishes/render.mjs upgraded --perf
uv run --script tools/city-finishes/gallery.py
python3 -m http.server 8765 --bind 127.0.0.1 --directory .scene-audit
```

服务运行后打开 [本地预览](http://127.0.0.1:8765/upgrade/)，另一个终端运行 `node tools/city-finishes/gallery.test.mjs`。右侧固定为候选。若本机还有上次试铺的同机位截图，可切换左侧。预览工具会检查版号、图像摘要、像素差异和模型工程。运动轨迹按 [机位](views.json) 和 [位移](routes.json) 采集。视频按 24 fps 编码，性能单独预热后采 60 帧。图层负对照保持渲染时间相同，检查各组至少有一帧实质变化，恢复后逐帧零差。故障模式阻断 Wayback，允许图源回退，模型失败或未就绪仍报错。

## 第 349 版验证记录

- [x] #732 使用 threejs-materials 核验 72 个植物模型、204 个目标槽。保留 13 张法线，新增 191 个法线和 204 个粗糙度绑定。14 个其它材质槽受保护。叶片法线按原图估算，部分树皮采用有损 JPEG。植物的图像像素预算增加 5.74%。
- [x] #733 使用 threejs-materials 核验 47 个地面模型、123 个材质槽。两轮输出字节一致。664 个原访问器和 17 个原 AO 绑定保留。浮尔顿路单独补铺约 2,959 平方米，增加 995 个三角形。
- [x] #734 使用 threejs-shaders 核验立面与屋顶。110 个样本瓦片、3,777,025 个顶点增加 15,108,100 字节的布局。两组关闭态 WebGL 像素对照零差。
- [x] #736 使用 threejs-materials 和 web-scene-realism 核验整合。765 条记录，371 项变更，其中 119 个模型共 212,377,576 字节。251 个建筑照片材质槽标记，实载 250 个去重材质实例。修复 10 处遮蔽，24 张外部遮蔽图均已生效。回放幂等，模拟撤销逐字段恢复。网页 GLB 共 2,745,125 个三角形。Blender 合并重复索引面后保留 2,120,049 个三角形，逐模型核对。回读工程有 371 个材质和 1,044 张内嵌图片。
- [x] #735 使用 threejs-performance 独立复核。桌面与模拟移动各 12 个机位，两版共 48 张全幅 PNG，隐藏树冠、地面、楼群后分别恢复，全部零差。两设备分别注入 99、76 次上游故障仍可加载。另有 24 个桌面机位、两段各 288 帧视频和 4 个路线机位的独立脚本可复跑。

快照 SHA-256 为 `93cc9e8e9074b8a8f21da508030c63faf972d0b4d885b176c902fb62ce299caf`，候选为 `e02485e382d1273f90c28710b8b48b661d7d255ca59333a481bee2a5ead8df8f`。源码未包含外部瓦片和二进制产物。各报告位于输出目录，含 `*-frames.json`、`*-perf.json`、`*-controls.json`、`upgraded-fault.json` 及独立验收的 `review/*-report.json`。

Chrome 159、Three.js r184、Apple M3 Ultra。在独立样本中，桌面和模拟手机街道机位的帧间隔 P95 均为 16.7 ms，主线程提交 P95 分别从 13.2 升至 15.3 ms、从 7.3 升至 9.0 ms。桌面 12 机位结束时 Three.js 纹理对象计数从 1,315 增至 1,809。四个补充机位的候选帧间隔 P95 为 16.7–16.8 ms。短测不代表独立 GPU 耗时、持续负载或真机表现。

OneMap 的部分请求返回 404，离线回放未包含提供方图标。回退影像可能模糊或过时。建筑照片的遮挡与模糊仍在，远楼窗格和屋面细节使用视觉估算。保留原树形，近看部分叶团仍有切片感。混合材质桥梁等未在地面清单内的模型未批量改写。室内、场馆、直播及 DOM 不在本次材质验收范围。

## Blender 街段与网页漫游

[浮尔顿路试段](street/README.md) 在本轮输出上追加四个用 Blender 加工的模型和一个远楼版本开关。使用 `--street` 生成独立预览，原城市材质包继续作为可回退输入。
