# 用 Blender 在本地批量渲染

适合从终端直接出图。用无界面 Chrome 导出公开空间，接着由本机 Blender 离线计算光线、材质和景深。输出留在本地，不需要启动网站、数据库或桌面应用。需要手动取景或导出可编辑工程时，使用 [Chrono Studio](../../desktop/README.md)。

## 第一张图

以下示例在 Apple 芯片 Mac、Node.js 22.22.2 或更新版本、Google Chrome 和 Blender 4.5 LTS 上使用。在仓库根目录打开终端。已安装 web 开发依赖时可跳过安装命令。Blender 可从[官网](https://www.blender.org/download/lts/4-5/)下载，也可以使用工作室安装的私有运行时。

```bash
npm ci --prefix web
BLENDER="/Applications/Blender.app/Contents/MacOS/Blender"
if [ ! -x "$BLENDER" ]; then
  BLENDER="$HOME/Library/Application Support/ai.chrono.metaverse.studio/runtime/Blender-4.5.17.app/Contents/MacOS/Blender"
fi
"$BLENDER" --version
mkdir -p desktop/dist
RUN="$(mktemp -d "$PWD/desktop/dist/shots.XXXXXXXX")"
MODELS="$RUN/models"
node tools/cinema/export.mjs "$MODELS" flower-town
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 \
  --python tools/cinema/batch.py -- --models "$MODELS" --output "$RUN/preview" \
  --width 672 --samples 5 flower-town-03
open "$RUN/preview/flower-town-03.png"
```

若版本命令报找不到文件，先把 `BLENDER` 改为实际可执行文件路径。首次导出需要联网，完成后会得到 `flower-town.glb` 和 `flower-town.json`。把这两个文件一起保留，后续渲染会核对 GLB 哈希。可用 `printf '%s\n' "$RUN"` 查看本次工作目录。

## 离线复拍

在同一终端执行。下面复用刚才的花店模型，输出第 3 个机位的 3360 × 1440 PNG 和同名 JSON。JSON 记有空间修订、镜头位置、对焦点、焦距、光圈、采样上限、设备及 Blender 版本。切换终端后需重新设置 `BLENDER`、`RUN` 和 `MODELS`。

```bash
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 \
  --python tools/cinema/batch.py -- --models "$MODELS" --output "$RUN/final" \
  --width 3360 --samples 64 flower-town-03
```

| 参数 | 如何选择 |
| --- | --- |
| `flower-town-03` | 指定一张，换成 `flower-town` 拍全部五张。支持同时传入多个空间或机位，每个空间要先导出 |
| `--width` | 宽度以像素计，高度按 21:9 自动计算。试拍用 672，正式出图默认 3360 |
| `--samples` | 默认 64。取景先用 5，检查噪点再提高采样 |
| `--metal` | 加在第二个 `--` 后启用 Apple GPU。默认 CPU，找不到 Metal 设备时去掉这个参数 |

要调整构图，修改 [shots.py](shots.py) 中对应机位的眼位、对焦点、焦距和光圈。坐标单位为米，Blender 的 Z 轴向上。将网页坐标 `[x,y,z]` 转为 `[x,-z,y]`。模型布局变化后应重新试拍，检查前景遮挡。输出路径相同会覆盖同名文件。

## 从 staging 批量拍摄

一次拍完[目录](../../web/build/studio-spaces.json)中的六个空间。沿用上面的 `BLENDER` 和 `RUN`，这次另存全量模型。最后一步制作相册才需要 Python 3 和 Pillow。

```bash
MODELS="$RUN/all-models"
OUT="$RUN/widescreen"
node tools/cinema/export.mjs "$MODELS"
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 --python tools/cinema/batch.py -- --models "$MODELS" --output "$OUT/frames" --metal
python3 -m venv "$RUN/venv"
"$RUN/venv/bin/python" -m pip install Pillow
"$RUN/venv/bin/python" tools/cinema/album.py "$OUT"
open "$OUT/contact.jpg"
```

导出器仅匿名读取 Studio 目录列出的公开场景，按组合成员版本获取快照，优先复用已校验的本地备份。保留 GLB 和同名 JSON 可离线复拍，重新执行导出会读取当时的线上版本。场景变更后请先以 `--width 672 --samples 5` 在另一目录试拍。省略 `--metal` 使用 CPU。命令末尾可追加空间编号或单张编号，例如 `flower-town-03`。每个空间的五个机位见 shots.py。

相册脚本校验三十张 3360 × 1440 的 PNG，生成精选、总览、含版本和摘要的清单及 ZIP。滨海湾使用项目内的水域轮廓、桥梁和步道模型，地表、雾、海面与晚霞均为本地布景。底图没有下载外部实时瓦片。来源为 Map Data © 2026 SLA、[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)、OpenFreeMap、OpenMapTiles。本流程不会改写线上场景或上传成片。

打开 `selects.jpg` 看六景精选，`contact.jpg` 看全部机位，`frames/` 里是无水印原图。交付包 `chrono-cinema.zip` 含原图、镜头记录和清单。若只渲染部分机位或修改了尺寸，直接查看对应的 PNG 即可。

## 从已有工程拍摄

在工作室进入办公室项目，点击「渲染图」里的「输出目录」，把下方 `OFFICE` 换成其中的工程路径。脚本会在内存中换用预设机位与灯光，保留源文件。一次可传多份 `空间编号=工程路径`。需要保留手调灯光时直接在 Blender 中按 F12。

```bash
OFFICE="/实际输出目录/scene.blend"
"$BLENDER" --background --factory-startup --disable-autoexec --offline-mode --python-exit-code 1 --python tools/cinema/render.py -- --output "$RUN/replay" --samples 32 "chronoai-office=$OFFICE"
```

## 维护者附录

以下命令用于复现实验。反射探针和地面烘焙使用原始第 3 版办公室工程与历史备份，和普通静帧渲染分开运行。

```bash
mkdir -p desktop/dist/cinema/replay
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
