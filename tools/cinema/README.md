# 后台布光和线上验收

## 实时光影发布

2026-12-13 仅更新 staging 场景数据。前厅从 347 升到 348，办公室从 4 升到 5，花店从 12 升到 13，滨海湾从 4 升到 5。街角 7 和滨海湾办公室 2 继承成员版本，保留原有通道。浏览器实时渲染，静态地面乘上 Cycles 的彩色照度。移动家具或改变坐标、材质、平铺比例都需要重新烘焙。

复现本轮使用发布前的六份 GLB 和首次备份。下文的重新导出会读取新版，另选目录以免覆盖旧输入。

```bash
BLENDER="$HOME/Library/Application Support/ai.chrono.metaverse.studio/runtime/Blender-4.5.17.app/Contents/MacOS/Blender"
DEST=desktop/target/cinema/replay
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 --python tools/cinema/surface.py -- desktop/target/cinema/scenes desktop/dist/cinema/backup "$DEST" --metal
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 --python tools/cinema/sky.py -- --sunset "$DEST/sunset.jpg"
```

用 realtime.mjs 的 realtime 函数传入固定修订的公开快照、以不含扩展名的文件名为键的 SHA-256 表和前厅 347 的公开快照。交付前核对 changes 里的实体和 styles 里的原样式。前厅、办公室使用 merge 包，花店与滨海湾分别使用 shop、marina-bay-exterior 地块。公开预览核对后按草稿修订发布，保留历史和默认样式编号。CDN append 校验了新增的六张贴图并保留原有 1464 项。

回退时用此次保存的管理快照和 changes 定位本次修改的字段，三方比对后恢复对应的灯光、天空、地材、办公室受光方式、城市水域和远景颜色，以及 cinema 样式色调。遇到后续改动须保留新编辑。重新预览和发布增量，不删除资源。不要直接用下方首轮发布的回退记录。

证据在 desktop/dist/cinema/web/live-cycles。Chrome 1440 × 900，M3 Ultra，横移三秒。前厅首次 52 FPS，最长间隔 223 毫秒，独立复测 59.7 FPS。其他五处 59.7 至 60 FPS。capture.mjs 的阶段名以 -mobile 结尾可模拟 390 × 844 触控。花店、前厅和滨海湾都通过了模拟横移。滨海湾仍可看到远处地图接缝。

## 从 staging 批量拍摄

在仓库根目录运行。依赖 web 的开发依赖、Chrome、Blender 4.5 和装有 Pillow 的 Python 3。为每次拍摄指定独立的工作目录和输出目录，避免覆盖之前的成片。

```bash
BLENDER="$HOME/Library/Application Support/ai.chrono.metaverse.studio/runtime/Blender-4.5.17.app/Contents/MacOS/Blender"
MODELS=desktop/target/cinema/scenes
OUT=desktop/dist/cinema/widescreen
node tools/cinema/export.mjs "$MODELS"
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 --python tools/cinema/batch.py -- --models "$MODELS" --output "$OUT/frames" --metal
python3 tools/cinema/album.py "$OUT"
```

导出器仅匿名读取 Studio 目录列出的公开场景，按组合成员版本获取快照，优先复用已校验的本地备份。保留 GLB 和同名 JSON 可离线复拍，重新执行导出会读取当时的线上版本。场景变更后请先以 `--width 672 --samples 5` 在另一目录试拍。省略 `--metal` 使用 CPU。命令末尾可追加空间编号或单张编号，例如 `flower-town-03`。每个空间的五个机位见 shots.py。

相册脚本校验三十张 3360 × 1440 的 PNG，生成精选、总览、含版本和摘要的清单及 ZIP。滨海湾使用项目内的水域轮廓、桥梁和步道模型，地表、雾、海面与晚霞均为本地布景。底图没有下载外部实时瓦片。来源为 Map Data © 2026 SLA、[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)、OpenFreeMap、OpenMapTiles。本流程不会改写线上场景或上传成片。

## 从已有工程拍摄

在仓库根目录使用 Blender 4.5.17。下例以工作室生成的办公室工程为输入，脚本只操作内存中的场景，输出按空间编号命名。一次可传多份 `空间编号=工程路径`。重跑时请指定空输出目录，以便保留之前的结果。

```bash
BLENDER="$HOME/Library/Application Support/ai.chrono.metaverse.studio/runtime/Blender-4.5.17.app/Contents/MacOS/Blender"
ROOT="$HOME/Library/Application Support/ai.chrono.metaverse.studio/projects"
OFFICE="$ROOT/436982c2-a094-4cd2-967e-e626177dafa7/d8be3b83-38ba-4f0d-a420-e40eede7e227/scene.blend"
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 --python tools/cinema/render.py -- --output desktop/dist/cinema/replay --samples 32 "chronoai-office=$OFFICE"
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode "$OFFICE" --python-exit-code 1 --python tools/cinema/probe.py -- chronoai-office desktop/dist/cinema/replay/office-probe.jpg
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode "$OFFICE" --python-exit-code 1 --python tools/cinema/floor.py -- desktop/dist/cinema/backup desktop/dist/cinema/replay
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 --python tools/cinema/sky.py -- desktop/dist/cinema/replay/sky.jpg
```

## 发布记录

本次只操作 staging。离线 PNG 采用宽银幕视角、冷暖布光和镜头景深。滨海湾离线海面与晚霞是示意背景。线上使用原有在线地图、灯光参数、反射全景和烘焙地面。花店灯位依据吊灯和筒灯包围盒估算，办公室补光依据桌面和窗洞估算。移动家具或改变地面 UV 后须重新烘焙。

| 空间 | 原修订 | 发布修订 | 改动 |
| --- | --- | --- | --- |
| chronoai-lobby | 346 | 347 | 保留十二个光源的位置，调节色温、能量和会客区机位 |
| chronoai-office | 3 | 4 | 增加室内环境、入口、反射探针和地面阴影 |
| flower-town | 11 | 12 | 增加窗光、吊灯、室内反射和入口，微调地板 |
| marina-bay | 3 | 4 | 更换暮色天空和天际线机位，显示扩展层 |
| street-corner | 6 | 7 | 前厅成员用 cinema 样式，花店保留扩展层，双向通道和位置不变 |
| marina-bay-office | 2 | 2 | 继承成员最新画面 |

`grade.mjs` 只生成实体变更。重新发布应以最新管理快照和上传回执为输入，逐字段审核。室内重建层用 merge 包，花店和滨海湾分别用 shop 与 marina-bay-exterior 地块草稿。用同一公开投影核对预览和基准，发布指定草稿修订。三处室内的默认样式为 cinema，使用 daylight 和线性渲染前的 RGB 色调，花店为 [156,159,168]，其他两处为 [187,193,202]。滨海湾默认 extended-full。新增已发布资源通过 CDN 的 append 模式合并，保留原索引并校验摘要。

## 证据和回退

运行 `node tools/cinema/backup.mjs --verify` 校验初始备份，运行 `node tools/cinema/capture.mjs review` 在新目录中复测默认入场视角。测试用 Mac Chrome、1440×900、Metal，横移三秒。移动触控在 Chrome 模拟。输出在 `desktop/dist/cinema/`，其中 `web/comparison.jpg` 是两个线上版本默认视角的原始截图对照，`comparison.png` 是离线效果对照。

回退前先比对实时头版本和实体哈希，保留后来的编辑。仅恢复前厅 rb.window-daylight、办公室 rb.floor、花店 floor 和滨海湾 bay.environment 的原始字段，并移除本次新增的 rb.cinema-window 与 cinema-window。只移除本次添加的样式和默认选择，街角前厅成员改回 extended-full。重建层引用的原始文件和管理侧未公开字段须从相应修订的管理快照取回。预览核验后按最新基准发布新的修订，不删除历史、共用资源或原扫描。
