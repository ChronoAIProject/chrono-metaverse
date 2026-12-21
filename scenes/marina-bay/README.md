# MBFC Tower 1 十四层 · 滨海湾外景

已有外景的默认构建仅应用显式编辑。全量编译和离线复验见[完整场景交付](../../docs/design/scene-delivery.md)。参数文件、局部更新与回滚命令见[场景数据化设计](../../docs/design/scene-recipes.md)。

## 外景建造与回放

正式入口 `build/main.ts` 从 [作者目录](../authoring/index.json) 编译场景，用 [外景规则](build/exterior.v1.json) 选择区域、扩展层和编号范围。第 349 版包含 672 条外景记录，室内设施和同区的看台由其他流程管理。旧版清单及历史补丁集中在 `build/legacy-catalog.ts`，仅离线对照调用 `buildCatalog(base, kit)` 时加载。

- **首次建造** 在没有可写外景编号且无显式编辑时生成 671 条地块操作。构建消息标出 `bay.tower1-above-office` 已保留或缺失。此楼体最低处高 3.21 米，穿过办公室上方 5 米的地块边界。在原有权限下，地块和实体区都无法单独补建这条记录。要完整复现第 349 版，目标空间须已保有与档案一致的楼体。缺失时可从完整作者目录离线还原，不能将地块构建结果作为完整复现发布。
- **已有外景** 在 `build/exterior.edit.json` 中按需声明编辑，只有 `{"version":1}` 时不产生操作。采用作者目录中的指定实体时，`catalog` 数组的每项提供 `id` 和编辑前的完整 `before` 实体。新增时 `before` 为 `null`。目标已一致时跳过，其余前值不一致、越界或多次写同一编号时整批报错。
- **步道局部编辑** 将 [步道描述](build/waterfront.v1.json) 的完整副本用作 `waterfront.after`，按需编辑 `site` 中的测站、端点、配准、贴图和标注，或修改石岸、铺装与栏杆参数。`waterfront.before` 默认使用该文件，先前没有 `site` 的 v1 描述沿用默认现场数据。只对外景规则列明的位置、缩放和材质偏移做浮点往返对齐。其他字段按原值判断人工修改冲突。

在已构建 SDK 的仓库根目录运行 `node --test scenes/marina-bay/build/*.test.mjs`，验证首次建造、地块权限、旧版对照、编辑冲突与重复回放。

基于 OneMap 官方三维地图下载并转换的滨海湾外景，作为扩展层接入现有的 `chronoai-lobby` 空间。复用系统已有的 52 个室内重建物件，通过系统自己的查看器和草稿接口验收。MBFC Tower 1 地址为 **8 Marina Boulevard, Singapore 018981**，位于滨海湾西南岸，金沙酒店在东偏北方向。

## 下载结果与来源

- 2026 年 11 月 25 日从 OneMap 首页点击 “3D Map”，打开的页面显示 “This feature is temporarily unavailable” 并提供返回首页的链接。旧域名 `www.onemap3d.gov.sg` 通过 HTTP 302 跳转到同一首页。[OneMap 首页](https://www.onemap.gov.sg/) · [维护公告](https://www.onemap.gov.sg/maintenance)
- 金沙原始下载使用的页面 `/3d` 和三维索引 `/omapi/tilesets/sg_noterrain_tiles/tileset.json` 在上述日期均返回 HTTP 404。
- 官方正射影像：https://www.onemap.gov.sg/maps/tiles/OrthoJPG/{z}/{x}/{y}.png
- 滨海东岸与花园的中远景优先使用固定版本的 Esri World Imagery。水库东岸取样点的源影像摄于 2022 年 8 月 6 日，局部施工状态可能与当前模型不同。更近的地面和核心城区使用 OneMap。[影像与署名](https://www.arcgis.com/home/item.html?id=992178c4e2cb416384dfb6339de5ac7a)
- 范围：西界经度 103.8500、南纬度 1.2780、东经度 103.8647、北纬度 1.2918。
- 下载 49 个最高精度 B3DM 分片，共 825,204,456 字节；另外下载 36 张第 17 级正射影像。
- 转换出 257 个建筑部件、4 块影像地面，并增加 7 个 Tower 1 楼体分片和示意楼板，合计约 184 MiB。含金沙酒店、艺术科学博物馆、摩天轮、滨海湾周边建筑。
- `assets/onemap/manifest.json` 保留原始分片地址、SHA-256、批次属性和下载时间，`marina-bay.tileset.json` 可作为本地三维分片入口。
- 署名：**Map Data © 2026 SLA**。原始数据没有随代码纳入 Git。

滨海中心的新达城一至四塔、Centennial Tower 和 Millenia Tower 采用 SLA OneMap 的公开派生几何存档。存档保留了建筑编号、位置和测量高度，移除了原始摄影纹理。六栋的窗带、石材和百叶采用现场照片经透视校正、调光并重复铺设，屋顶和背立面按可见面近似。每个 GLB 内嵌独立的颜色及粗糙度图集，建筑放置记录见 `build/marina-centre-towers.json`。新达城五塔仍由原有地图表示。[OneMap 几何存档](https://github.com/cheeaun/om3d/tree/ac451b84/optimized-tiles)

新达城四栋的改编贴图按 CC BY-SA 3.0 分发，原照由 CEphoto / Uwe Aranas 拍摄。Centennial 与 Millenia 的改编贴图按 CC BY-SA 4.0 分发，两栋立面原照由 Daniel Case 拍摄，Millenia 屋顶实拍来自 Matti Blume。[新达城原照](https://commons.wikimedia.org/wiki/File:Singapore_Marina-Mandarin-Singapore-Hotel-03.jpg) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) · [Centennial 原照](https://commons.wikimedia.org/wiki/File:Centennial_Tower_with_Millenia_Walk_skylight,_Singapore.jpg) · [Millenia 原照](https://commons.wikimedia.org/wiki/File:Centennial_Tower_and_Millenia_Tower,_Singapore,_by_day.jpg) · [临湾屋顶原照](https://commons.wikimedia.org/wiki/File:Marina_Bay,_Singapore_(P1110054).jpg) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)

浮尔顿步道沿滨海蓄水池西岸建模了约 165 米直岸。岸线两端的纬度、经度分别为 `1.2849604, 103.8539466` 和 `1.2863666, 103.8544468`。步道描述的 `site.quay` 保存投影到 OneMap 外景的米制端点，构建时与建筑一起配准到办公室。步道有铺石记录，石板宽度、岸墙横截面及栏杆高度依据行人尺度估算。地图数据 © OpenStreetMap contributors，ODbL 1.0。[岸线](https://www.openstreetmap.org/way/687912605) · [浮尔顿步道](https://www.openstreetmap.org/way/479233715) · [许可](https://www.openstreetmap.org/copyright)

South Beach Tower 与 South Beach Residences 的塔身和斜屋顶采用同一批 OneMap 派生测绘数据。北塔的测绘记录还包括低层园区，场景仅提取塔身。九条地图部件记录用于保留裙楼并替换重复的塔楼。玻璃窗墙取自 Diego Delso 的 2023 年照片，背向立面参考 Daniel Case 从康莱德酒店拍摄的照片。屋顶钢构按测绘坡面和照片中的格距生成，杆径为估值。贴图经透视校正、明度调整和裁切，背面及被遮挡的窗格按可见面近似，改编贴图以 CC BY-SA 4.0 分发。[双塔原照](https://commons.wikimedia.org/wiki/File:South_Beach_Towers,_Singapur,_2023-08-18,_DD_21.jpg) · [侧面原照](https://commons.wikimedia.org/wiki/File:Hotel_Marriott,_Nicoll_Highway,_Singapur,_2023-08-18,_DD_14.jpg) · [背向原照](https://commons.wikimedia.org/wiki/File:JW_Marriott_Singapore_from_Conrad_Centennial.jpg) · [贴图许可](https://creativecommons.org/licenses/by-sa/4.0/)

## 系统内预览

滨海艺术中心露天剧场两侧的临水树列依据 OneMap 正射影像中可辨的 22 个树冠布置。冠幅与方向取自影像，树形和高度按两种阔叶树扫描素材估算。坐标与测量值保存在 `references/esplanade-promenade-trees.json`。[OneMap](https://www.onemap.gov.sg/) · [Jacaranda Tree，CC0](https://polyhaven.com/a/jacaranda_tree) · [Island Tree 01，CC0](https://polyhaven.com/a/island_tree_01)

滨海艺术中心东侧约 145 米岸墙与露天剧场旁的浮码头按正射影像布设。墙顶和栏杆高度按跨湾实拍估算，内侧坡面接回场景原有地坪。重建入口为 `scripts/bake-esplanade-east-quay.py`，沿岸树列使用同一坡面确定树根标高。[OneMap](https://www.onemap.gov.sg/) · [码头地图轮廓](https://www.openstreetmap.org/way/256275113) · [跨湾实拍](https://commons.wikimedia.org/?curid=152986183)

步道靠建筑的一侧有四段低矮绿化，沿 One Fullerton 底层影像可辨的绿带重建。花槽宽度、植物高度和枝条朝向采用估值。枝叶采用同一张带透明遮罩的图集，与花槽一起储存在场景附带的 GLB 中。[Poly Haven · Shrub 01，CC0](https://polyhaven.com/a/shrub_01)

One Fullerton 临水入口的玻璃侧墙和后墙采用 Андрей Бобровский 于 2014 年 3 月 14 日拍摄的照片，经裁切、透视校正和阴影调整。门廊开口配准至 OneMap 立面，门廊进深、后方台阶和玻璃回折面的尺寸按照片估值。地坪使用花岗岩扫描。[现场照片](https://commons.wikimedia.org/wiki/File:Singapore_-_panoramio_(109).jpg) · [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) · [石材来源，CC0](https://polyhaven.com/a/granite_tile_04)

浮尔顿路靠建筑一侧的 14 株金蒲桃按新加坡国家公园局 2021 年 Trees.sg 名录定位，树高落在当年记录的 6–9 米、9–12 米区间内。树冠与树皮为视觉重建，模型随场景分发。铺装截取自花岗岩扫描的单块石材，以真实米制尺寸贴到石板上。[树木名录快照](https://github.com/cheeaun/sgtreesdata/tree/c97d9454adfddfc984f6fa0693c57739b002e79e) · [叶片素材](https://polyhaven.com/a/island_tree_01) · [树皮素材](https://polyhaven.com/a/eucalyptus_bark) · [石材素材](https://polyhaven.com/a/granite_tile_04)

全市街道与滨水树冠沿用公开场景内 14 个 `landscape.canopy` 分块的编号及树位。996 个树位中，185 个与单独建模的树根相距小于 10 厘米。其余 754 株阔叶树使用三个扫描树形，57 株棕榈借用游戏王棕模型。树位记录保存在成员坐标系，生成入口为 `scripts/bake-city-street-trees.py`。冠幅、高度与树形为近似值。[NParks 名录快照](https://github.com/cheeaun/sgtreesdata/tree/c97d9454adfddfc984f6fa0693c57739b002e79e) · [Poly Haven 扫描树，CC0](https://polyhaven.com/a/jacaranda_tree) · [0 A.D. 王棕，Wildfire Games，CC BY-SA 3.0](https://github.com/0ad/0ad/tree/61a3b9507d974084e6badb88a0826bd89a6d5b8b/binaries/data/mods/public/art)

达尔豪西纪念碑的高度与轴向取自 OneMap 测量模型。石阶、角墩及四盏灯按实拍估定细部。材质文件 `references/dalhousie-obelisk-surfaces.jpg` 由 Mike Peel 与 Terence Ong 的照片裁切、透视校正和调色，改编图集按 CC BY-SA 4.0 分发。[Mike Peel 的 2023 年照片，CC BY-SA 4.0](https://commons.wikimedia.org/wiki/File:At_Singapore_2023_112.jpg) · [Terence Ong 的灯柱照片，CC BY 2.5](https://commons.wikimedia.org/wiki/File:Daihousie_Obelisk_2.JPG) · [改编图集许可](https://creativecommons.org/licenses/by-sa/4.0/)

高街中心、半岛广场与国家法院的两座塔楼按 OpenStreetMap 轮廓和标高配准。窗带与立柱来自 2005、2022 和 2023 年的实拍，背面复用同楼可见的立面，立柱出挑深度按照片估算。高街中心照片由 Sengkang 自由授权使用。半岛广场与法院的改编贴图和模型按 CC BY-SA 4.0 分发。[高街中心](https://commons.wikimedia.org/wiki/File:High_Street_Centre_2,_Dec_05.JPG) · [Diego Delso 的半岛广场照片](https://commons.wikimedia.org/wiki/File:Peninsula_Plaza,_Singapur,_2023-08-18,_DD_19.jpg) · [Wzhkevin 的国家法院照片](https://commons.wikimedia.org/wiki/File:State_Court_Tower,_Singapore_-_2022-07-26.jpg) · [改编许可](https://creativecommons.org/licenses/by-sa/4.0/) · [地图数据许可](https://www.openstreetmap.org/copyright)

驳船码头 45 至 85 号之间的 40 栋临河店屋按 OpenStreetMap 独立地块、楼层和高度建模。OneMap 正射影像用于估读岸线、屋面分段和逐户瓦色。12 个排除框覆盖原有的 40 个矢量地块。门窗与雨棚按同街实拍近似，岸墙高度和屋脊为估值。[OpenStreetMap 数据许可](https://www.openstreetmap.org/copyright) · [OneMap](https://www.onemap.gov.sg/)

店屋图集裁切、透视校正并调色自 Frank Schulenburg 的街面照片、Balou46 的隔河照片与 Chensiyuan 的俯拍。改编图集与模型以 CC BY-SA 4.0 分发。[Frank Schulenburg，CC BY-SA 4.0](https://commons.wikimedia.org/wiki/File:Shophouses_on_Boat_Quay,_Singapore_(2023)-L1003691.jpg) · [Balou46，CC BY-SA 3.0](https://commons.wikimedia.org/wiki/File:SG-riverside-boat-quay.jpg) · [Chensiyuan，CC BY-SA 4.0](https://commons.wikimedia.org/wiki/File:Boat_Quay_in_Singapore_(Cropped).jpg) · [改编图集许可](https://creativecommons.org/licenses/by-sa/4.0/)

维多利亚剧院面向草坪的两翼按 OneMap 测绘立面定位。拱窗铁艺、柱间海报、山花与中央入口取自同一张正面照片。照片中的小片遮挡以邻近墙面补全，柱身与洞口进深按比例估读。改编图集及模型以 CC BY-SA 4.0 分发。[TTangMonuments 的现场照片，CC BY-SA 4.0](https://commons.wikimedia.org/wiki/File:Victoria_Theatre_and_Victoria_Concert_Hall,_with_54m_high_Clock_Tower.jpg) · [改编图集许可](https://creativecommons.org/licenses/by-sa/4.0/)

皇后坊喷泉的池沿、碗心和莱佛士基座按 OneMap 正射影像定位。雕像由三张照片的轮廓重建，背面、基座高度与水位为估值。构建脚本使用项目已有的 Three.js 等值面实现。改编图集及模型以 CC BY-SA 4.0 分发。[Ralff Nestor Nacor 的正面照片](https://commons.wikimedia.org/wiki/File:Stamford_Raffles_Monument,_Singapore,_August_2023.jpg) · [Mike Peel 的左侧照片](https://commons.wikimedia.org/wiki/File:At_Singapore_2023_090.jpg) · [Mike Peel 的右侧照片](https://commons.wikimedia.org/wiki/File:At_Singapore_2023_093.jpg) · [OSM 喷泉测绘记录](https://www.openstreetmap.org/way/688830991/history/2) · [许可](https://creativecommons.org/licenses/by-sa/4.0/)

皇后坊周围的 32 株开展型树木按 NParks 树位与估算冠幅放置。枝叶取自 Poly Haven 扫描树的局部分组，依照扫描枝向弯曲和排列，减少整冠切片在步行视角出现的水平边缘。树形为近似。[Poly Haven Jacaranda Tree，CC0](https://polyhaven.com/a/jacaranda_tree)



浮尔顿路双向车道按 OSM 单向中心线与车道数生成；转向开口保持可通行。六段路侧及中央绿带沿 OneMap 正射影像描绘。路面颗粒采用 2.08 米宽的沥青扫描，路宽、标线和路缘高度为重建估值。用 `scripts/bake-fullerton-road.py` 传入该区域 OSM XML 和 1K 沥青原图可重新烘焙。[道路](https://www.openstreetmap.org/way/22919331) · [OneMap](https://www.onemap.gov.sg/) · [沥青](https://polyhaven.com/a/asphalt_01) · [草皮](https://ambientcg.com/a/Grass004)

莱佛士林荫道与淡马锡道周边的车道、分流岛和步道共用一个地面模型。运行 `python scripts/bake-marina-centre-roads.py` 可从仓库内的道路中心线、正射影像描绘的边界和扫描纹理重建。标线、轮迹、路缘高度与铺装尺度为估值。[道路线形与许可](https://www.openstreetmap.org/copyright) · [OneMap](https://www.onemap.gov.sg/) · [沥青](https://polyhaven.com/a/asphalt_01) · [草皮](https://ambientcg.com/a/Grass004) · [花岗岩](https://polyhaven.com/a/granite_tile_04)

在仓库根目录先安装 `web` 和 `sdk/typescript` 的依赖、编译 SDK，再进入本目录：

```sh
npm run dev
```

打开 http://127.0.0.1:4321/s/chronoai-lobby 。这是系统原有查看器，以拉取的空间状态加上本次扩展操作运行。选择“优化 + 扩展”时，办公室保持默认取景主体，滨海湾以真实米制尺寸作为窗外背景。所有外景物件标记 `props.background: true`：不拉远默认镜头，不显示巨大的地块边框，不参与室内剖切或点选；远裁面单独覆盖城市。选择“优化”可查看原有办公室。外景模型资源进入同一空间后，也可通过正式的草稿预览页查看。

截图和浏览器加载报告：

```sh
npm run shot
```

默认使用 macOS 已安装的 Chrome，截图输出在 `out/native-shots/`。

## 配准假设

地理参考来自官方 Tower 1 模型：纬度 `1.2801706774251347`、经度 `103.85419949862057`。模型的地心坐标经过 glTF 轴向校正后，转换为米制、y 向上的局部坐标，保留原始比例和建筑贴图。

办公室位于 **MBFC Tower 1 内部的十四层**。原先按整栋楼的外包范围对齐，会让窗边落到该高度的外墙之外；现在用官方楼体在办公室高度的截面，匹配现有主玻璃的方向，并检查室内地面全部位于楼体内。`build/placement.json` 记录统一旋转约 −6.545°、平移约 `[4.042, 0, 1.606]` 米，最终局部 +Z 指向北偏东约 18.455°；已有办公室坐标保持原位。

现有室内扫描没有提供绝对标高与单元号。十四层楼板暂按 **60 米标高**，办公室沿外墙的位置暂取临滨海湾一侧，仍需现场核准。官方数据没有室内平面图，不能据此确定具体单元。

`build/own-tower.json` 保留完整 Tower 1 外壳；`scripts/align-office.py` 从它生成下部楼体、上部楼体、十四层外墙四片和一块示意结构楼板。距办公室 80 米以内，上部楼体剖开供室内查看；拉远后补回官方完整外壳，显示“ChronoAI · 14层办公室”标记，点击返回室内。示意楼板不代表整层装修或房间布局。楼体分片作为背景加入同一扩展地块。

模型和贴图在浏览器的 `CacheStorage` 中保存，缓存名为 `chrono-metaverse-models-v1`，总量上限 512 MiB，超过后清理较早的资源。刷新先向服务器重新验证预览授权、读取最新草稿，再复用同一授权和修订下已经校验哈希的资源。缓存键只保存授权作用域的哈希。浏览器禁用存储时照常联网加载；清除站点数据会移除缓存。线上原件仍存于现有系统的 MongoDB GridFS，本地下载与转换文件位于本目录的 `assets/`。

缓存和查看器是通用能力。场景的名称、标记文字、实体引用、显示距离及配准参数集中在 `context.json`，楼层沿用 `build/alignment.json` 的来源数据；剖面边界直接从拉取的 `space.json` 实体区推导，不在生成器中重复填写办公室坐标。其他空间可以更换这些输入及模型，不需要修改查看器。通用字段见 `docs/SHAPES.md` 的 `backgroundView` 与 `landmark` 说明。

`.venv/bin/python scripts/check-context-reuse.py` 使用临时工作区验证不同名称、楼层、实体编号、平移及 90° 旋转，不修改当前场景。它复用本地已下载的模型，不联网；报告保存在 `out/context-reuse-check.json`。验收脚本的模型数量、远景分片数量、标记名称及点击返回范围也从当前场景清单推导。

`context.json` 的 `oneMap` 配置集中定义下载范围、地理参考、楼层、标高、朝向、宿主建筑来源编号、初始位置、来源署名和影像标签；空间、地块及区域编号从 `metaverse.json` 和拉取的 `space.json` 读取。下载、转换和地面生成脚本均支持 `--workspace <目录>`，宿主建筑分片从下载清单查找，更换地点不用改脚本。修改配置后，依次重跑转换、地面和楼内配准脚本即可整体调整。当前环境由 `build/environment.json` 中的普通背景物件提供：原始建筑覆盖范围的近景使用 OneMap 正射影像，拉远使用 Esri World Imagery (Clarity) 的全球回退，海陆随实际地图延续到新加坡海峡与周边陆地。天空使用空间中的等距柱状全景贴图，不再使用有限球壳。该配置已完成楼内配准；若改变地理参考或 `placement.json`，需同步调整环境的 `origin` 和 `heading`。全球回退最高使用第 13 级，避免更高级别卫星影像的海面拼接色块；远处影像有意较模糊。地图不生成高程、海浪或新的三维建筑。

`.venv/bin/python scripts/check-import-reuse.py` 通过本机模拟源验证两个不同地点、楼层、宿主建筑、空间、区域及影像级别的完整下载和转换流程，不依赖线上数据或现有资源；该检查也纳入持续集成。

## 连续环境与重新构建

`build/main.ts` 优先沿用空间里同编号的环境物件；首次构建才用 `build/environment.json`。存在连续环境时跳过旧 `ground.json`，并移除当前场景前缀下已淘汰的静态地面、水面和天空壳，避免再次构建退回有边界的背景。环境贴图仍按资源哈希从空间拉取，瓦片由浏览器按镜头加载，公开 URL 由浏览器按提供方 HTTP 缓存规则复用；可计算新鲜期时使用地图与三维共享的 256 MiB 缓存，否则使用浏览器原生 HTTP 缓存。

这些参数只属于本目录的场景数据。平台环境协议、编辑操作和渲染代码不依赖 MBFC、OneMap、空间编号或本目录。用户可以通过普通空间编辑更换位置、影像来源和天空。

## 重新下载、转换和校验

```sh
node ../../sdk/typescript/dist/cli.js pull
uv venv .venv --python 3.14
uv pip install --python .venv/bin/python -r requirements.txt
.venv/bin/python scripts/download-onemap.py
.venv/bin/python scripts/convert-onemap.py
.venv/bin/python scripts/prepare-ground.py
.venv/bin/python scripts/align-office.py
.venv/bin/python scripts/verify-scene.py
```

下载脚本读取配置的公开端点；无需账户并不代表全部入口允许外部访问。2026-11-13 从本系统域名实测，地图与部分三维分片可读取，但三维总索引返回 `403: Direct download is not permitted`。遇到这种限制应使用空间内已有资源、获准的数据集或其他提供方；通用加载器只访问物件配置的入口，不改变来源标识。模型按建筑拆分，每个物件的局部原点在底面中心；贴图裁剪到当前建筑使用的范围，最大边长 2048；每物件最多 9 万三角形。

室内重建来自空间的 seq 5；保存外景后的空间版本为 seq 8。重新拉取工作区时：

```sh
node ../../sdk/typescript/dist/cli.js pull
node scripts/cache-office-assets.mjs
node ../../sdk/typescript/dist/cli.js check
node ../../sdk/typescript/dist/cli.js build
```

重新拉取会同时得到已保存的背景。配准生成器按通用的背景标记筛出主体；预览验收替换当前配置前缀下的背景记录，避免重复计数。

`layout.json` 定义室内实体区和 `marina-bay-exterior` 外景地块，已通过系统管理接口加入原空间（seq 6），seq 7 补入办公室上方的虚拟范围以容纳完整楼体。原来的室内重建物件、锚点与扫描资源沿用空间已有数据。所有外景实体都在扩展层，使用稳定的 `bay.*` 编号。

上传转换后的模型并生成系统草稿：

```sh
node scripts/upload-models.mjs --probe
node scripts/upload-models.mjs
node ../../sdk/typescript/dist/cli.js check
node ../../sdk/typescript/dist/cli.js push --inline --preview-ttl 604800
```

仅重做楼体剖面时运行 `node scripts/upload-models.mjs --host`，其余 261 个模型直接复用已有资源，通过摆放变换整体配准。上传脚本最多并发三个模型，逐个等待系统的 GLB 核对任务完成。服务器已有同一模型时复用；上传清单保存在 `out/model-uploads.json`。`push` 生成系统预览链接，记录于 `out/drafts.json`。草稿不会自动发布；按建造技能要求，由人看过系统预览后再发布。

`node scripts/check-system-preview.mjs` 直接打开线上系统生成的预览链接，依次验收扩展视图和原有室内视图，保存加载报告与截图到 `out/system-preview-check.json`、`out/system-shots/`。

`node scripts/check-office-overview.mjs` 在同一原生预览中验收完整楼体、办公室标记与点击返回，同时检查刷新后的资源下载数为零、预览授权重新验证，报告保存至 `out/office-overview-check.json`。

2026-11-12 楼内配准验收：所有 263 个扩展物件通过范围与模型校验；线上原生预览加载 315 个物件、287 个模型实例，300 个资源请求成功，无脚本或网络错误。办公室地面全部位于 Tower 1 的对应高度截面内，最近外墙余量约 0.12 米。默认取景与原有办公室一致。

2026-11-12 缓存与整楼验收：新草稿包含 268 个外景物件，原生预览共加载 320 个物件、292 个模型实例；首次下载 305 份资源，刷新后资源下载数为 0，预览授权两次均重新验证。拉远能看到完整 Tower 1 和十四层办公室标记，点击返回室内。线上无脚本或网络错误，场景保持草稿状态。

2026-11-12 用户确认预览后保存至原空间：`seq 8`，提交 `aa65f277caf34001b23eb9af3beba69e`。保存后读取快照确认新增 268 个背景物件，原有 52 个室内物件的哈希、6 个锚点和扫描资源均一致。

NS Square 临水施工平台的岸线取自 2026 年 10 月 31 日 Sentinel-2C 的 10 米真彩色影像。平台表面使用该影像和 Poly Haven 的 Concrete Floor 02 扫描。水侧桩墙、护栏及高程按 2026 年 9 月的现场照片估算。场景在 OpenFreeMap 的水域要素仍保留旧施工边界时，将该段水面接到围护外缘。Contains modified Copernicus Sentinel data 2026. [Sentinel-2 产品](https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/S2C_48NUG_20261031_0_L2A) · [现场照片](https://commons.wikimedia.org/wiki/File:The_Float@Marina_Bay_undergoing_demolition,_Sep_2026.jpg) · [Concrete Floor 02，CC0](https://polyhaven.com/a/concrete_floor_02) · [OpenStreetMap 数据许可](https://www.openstreetmap.org/copyright)

滨海湾金融中心二、三号楼和 Ocean Financial Centre 的办公幕墙由 OSM 玻璃立面范围与 OneMap 实测模型配准。每栋在楼高的 23%、52%、81% 处采集六个方向的线性光照，把周边楼体、街道、水面和天空保存为反射贴图。查看器按窗面高度与观察方向取样。每一层的采样位置在塔楼中央，近距离的倒影采用这个位置估算。原始建筑编号、玻璃范围和采样高度列于 `references/financial-district-glass.json`。[建筑师项目资料](https://www.kpf.com/project/marina-bay-financial-centre) · [OneMap](https://www.onemap.gov.sg/) · [OpenStreetMap 数据许可](https://www.openstreetmap.org/copyright)

跨湾日景用六个实拍机位对照开阔天空、水面和楼群的相对亮度。显示全景在 ACES 色调映射前增加 0.45 档曝光。太阳直射占比、漫射探针和线性反射光照仍由同组 HDR 数据计算。鱼尾狮方向在该组测量中水面偏暗。[金融区实拍一](https://commons.wikimedia.org/?curid=157871412) · [金融区实拍二](https://commons.wikimedia.org/?curid=137548517)

蓄水池中心水色按 2026 年八期 Sentinel-2 L2A 影像估算。在距岸 55 米以上的水域选取 20 米样本，以两个短波红外波段分别拟合可见光统计值，估计水体的漫反射颜色。天空、建筑倒影和阳光闪点由查看器另行计算。晨间场景采用其中 8 月 22 日经短波红外校正的一组较深水色，近岸水色按同一组卫星影像的稳定水域扩至湾心外 480 米，在 600 米内平滑过渡。八期拟合值单独保留。该估计受水质和大气校正影响，空间范围及各期观测见 `references/marina-reservoir-water.json`。Contains modified Copernicus Sentinel data 2026. [Earth Search Sentinel-2 L2A](https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a)

蜻蜓湖与两座温室之间的林带依据航拍、覆盖分类和两种尺度的树高图估算。764 个树位共用两种阔叶树扫描，园内逐株位置、树种与树高均为近似值。来源、估算方法与米制坐标保存在 `references/garden-lake-canopy.json`。使用 `scripts/bake-garden-lake-canopy.py` 和两份 Poly Haven 1k glTF 可重新生成模型。[OneMap](https://www.onemap.gov.sg/) · [Meta/WRI](https://registry.opendata.aws/dataforgood-fb-forests/) · [ESA WorldCover](https://doi.org/10.5281/zenodo.7254221) · [ETH Global Canopy Height](https://doi.org/10.3929/ethz-b-000609802) · [Lang 等，2023](https://doi.org/10.1038/s41559-023-02206-6) · [Tree Small 02](https://polyhaven.com/a/tree_small_02) · [Island Tree 01](https://polyhaven.com/a/island_tree_01)

超级树林的 12 个冠架沿用 OneMap 的树位、冠幅与高度。外缘的钢构件按蜻蜓湖边两张日间照片估算，中心平台、植生柱和空中步道使用原测绘表面。将原始 GLB 放入同一目录后，可用 `scripts/bake-supertree-grove.py` 重建，源文件哈希和冠幅记录在 `references/supertree-grove.json`。[OneMap](https://www.onemap.gov.sg/3d) · [蜻蜓湖实拍，2012](https://commons.wikimedia.org/?curid=20457961) · [蜻蜓湖实拍，2019](https://commons.wikimedia.org/?curid=85563664)

蜻蜓湖栈道沿用 OneMap 桥面轮廓，在三个入口衔接原有标高。临水段桥面高出水面约 0.8 米，按两张湖边实拍估算，边梁厚约 0.23 米，支撑中心间距约 2.6 米。以原始栈道 GLB 为参数运行 `scripts/bake-dragonfly-boardwalk.py` 可重建。[OneMap](https://www.onemap.gov.sg/3d) · [2012 年蜻蜓湖实拍](https://commons.wikimedia.org/?curid=20457961) · [2019 年蜻蜓湖实拍](https://commons.wikimedia.org/?curid=85563664)

滨海大道和临水步道的四块草坪沿用 `references/promontory-turf.json` 中的测绘轮廓。短草的宽度和高度按邻近街区的地面照片估算，斑块颜色和覆盖率使用注册到场景的航拍影像。[Downtown 地铁站出口附近草坪](https://commons.wikimedia.org/?curid=52009484) · [2020 年滨海大道草坪实拍](https://commons.wikimedia.org/?curid=100059953)
