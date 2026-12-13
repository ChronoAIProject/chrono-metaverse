# Chrono Studio 本地渲染

面向 macOS 14 及以上的 Apple 芯片 Mac。用 Three.js 在本地预览并选机位，点一次「渲染当前镜头」即可在后台运行 Blender Cycles，得到图片和可继续编辑的工程。需要批量出图或使用 Metal 时，直接看[命令行渲染教程](../tools/cinema/README.md)。

## 第一次启动

已有 `Chrono Studio.app` 时可直接双击打开。使用源码时，先安装 Xcode 命令行工具、Rust 1.95 和 Node.js 22.22.2 或更新的受支持 LTS，在仓库根目录执行以下命令。无需启动数据库、API 或网站。

```bash
npm ci --prefix web
npm ci --prefix desktop
npm --prefix desktop run build
open 'desktop/target/release/bundle/macos/Chrono Studio.app'
```

本机构建的应用使用临时签名，未经过 Apple 公证。预览时无需安装 Blender。第一次渲染前，工作室会检测官方签名的 Blender 4.5 或 5.x。若没有兼容版本，点击「安装 Blender」，工作室会下载并校验官方 4.5.17 LTS 安装包，约 312 MB，建议预留 3 GB。引擎安装后可离线使用。

## 从示例得到第一张图

1. 在「本地项目」选择「松影会客厅（示例）」。拖动旋转、滚轮缩放，用平移工具调整主体，打开三分线检查画面边缘。取景框固定为 16:9，右侧可调垂直视角。
2. 选「预览」，点「渲染当前镜头」。取景时显示的是实时预览，点击后才会运行 Cycles。桌面版使用 CPU，一次渲染一张，当前任务无法中途取消。
3. 完成后检查「渲染图」。在「三维视图」调整机位，切换高清或 4K 再拍一张。两次结果分别保存，可从渲染记录回看。
4. 点击「输出目录」查看 `render.png`、`scene.blend` 和 `output.json`。选「在 Blender 中打开」可继续改灯光、材质和相机。要保留这些调整，请在 Blender 中另存工程。工作室下次渲染仍从项目 GLB 开始。

| 画质 | 像素 | Cycles 采样上限 | 用途 |
| --- | --- | ---: | --- |
| 预览 | 640 × 360 | 8 | 快速确认主体、遮挡和取景 |
| 高清 | 1920 × 1080 | 32 | 检查材质和光影 |
| 4K | 3840 × 2160 | 64 | 确认构图后输出成片 |

![松影会客厅本地渲染示例](studio-render.jpg)

## 载入在线空间

点击「在线空间」，选择一个 staging 空间或输入公开空间编号。无需登录，应用只请求公开版本。导入完成后项目名包含来源编号和版本号，重开时优先恢复上一次选择。离线查看和 Blender 渲染只用本地副本。再次载入会按当时版本新建项目并保留旧副本。

本地副本包含静态模型、几何和贴图。实时事件、第三方动态地图与流式远景不会保存在 GLB 中。组合空间会下载各成员用到的资源，耗时、显存和磁盘占用取决于场景大小。导入阶段可取消，保存阶段请等写入完成。协议、容量和回退步骤见[在线空间设计](../docs/design/studio-online.md)。

例如，打开「在线空间」，输入 `flower-town`，选择街角花店。等待项目保存完成，调整取景后按上面的步骤渲染。再次打开本地项目会使用已下载的版本。需要线上最新布局时，重新从「在线空间」导入即可。

## 自带模型和常见问题

选择「导入 GLB」打开可信的 GLB 2.0 单文件静态网格，最大 256 MiB。图片与缓冲区都要内嵌。分离的 glTF、外置纹理、点云和依赖额外解码器的压缩模型需要先转换。

| 现象 | 处理方法 |
| --- | --- |
| 找不到 Blender | 确认官方应用位于 `/Applications/Blender.app` 或 `~/Applications/Blender.app`，点版本旁的刷新按钮，或使用工作室安装的私有引擎 |
| 在线空间找不到或资源不可见 | 检查 staging 空间编号、匿名访问与网络连接。工作室不读取私有草稿 |
| 渲染结果和三维预览不同 | 先检查相机和遮挡。Cycles 会重新计算光照与反射，如果需要与网页相同的实时事件或地图，请保留网页截图 |
| 想恢复上一次镜头 | 在渲染记录里打开对应的 `scene.blend`。三维视图临时移动的机位不会自动保存 |

## 文件和隐私

应用无需登录，不启动服务，不上传项目。数据根目录是 `~/Library/Application Support/ai.chrono.metaverse.studio/`。顶栏文件夹按钮打开当前项目。安装时通过 HTTPS 访问 Blender 官方站点。选择在线空间时还会读取 staging 及 CDN。仅导入可信模型，格式检查和关闭脚本自动运行不能替代系统隔离。

| 目录 | 内容 |
| --- | --- |
| `projects/demo` | 内置示例及其输出 |
| `projects/<项目编号>` | `model.glb` 副本和 `name.txt` |
| `projects/<项目编号>/<输出编号>` | PNG、可编辑工程和 `output.json` |
| `runtime/Blender-4.5.17.app` | 可选的私有引擎 |

退出应用后可备份整个 `projects`。要释放空间，先备份，再移走不需要的项目目录或单次输出目录。删除应用不会自动删除项目或私有引擎。移走 `runtime` 可单独卸载私有引擎。

## 开发与验证

安装 Apple 命令行开发工具、Rust 1.95 和 Node 22.22.2 或更新的受支持 LTS。以下命令均在仓库根目录执行。

```bash
npm ci --prefix web
npm ci --prefix desktop
npm --prefix desktop run dev
```

停止开发实例后打包。本地构建为临时签名，没有 Apple 公证，供本机验证。安装包未捆绑 Blender。

```bash
npm --prefix desktop run build
codesign --verify --deep --strict 'desktop/target/release/bundle/macos/Chrono Studio.app'
open 'desktop/target/release/bundle/macos/Chrono Studio.app'
```

日常检查不下载 Blender。

```bash
cargo fmt --manifest-path desktop/Cargo.toml --check
cargo clippy --release --manifest-path desktop/Cargo.toml --locked --all-targets -- -D warnings
cargo test --release --manifest-path desktop/Cargo.toml --locked
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run format:check
npm --prefix web test
npm --prefix web run build
npm --prefix web run build:studio
```

在 `web/` 目录运行 `node --experimental-strip-types build/studioSmoke.ts`，使用 Playwright Chromium 或设 `CHROME_CHANNEL=chrome`。此测试替换原生接口，验证真实 GLB、画布像素、取景、下载重试与三档窗口。

原生验证要求登录图形桌面并先生成工作室前端。以下测试用临时项目目录，直接操作 WKWebView。无引擎时验证取景和安装入口，存在兼容引擎时触发真实渲染，核对 640×360 图片和记录。测试代码仅编入 `smoke` 构建。

```bash
STUDIO_TEST_RUNTIME="$HOME/Library/Application Support/ai.chrono.metaverse.studio/runtime" cargo run --release --manifest-path desktop/Cargo.toml --features custom-protocol,smoke
BLENDER_BIN="$HOME/Library/Application Support/ai.chrono.metaverse.studio/runtime/Blender-4.5.17.app/Contents/MacOS/Blender" cargo test --release --manifest-path desktop/Cargo.toml renders_and_reopens_moved_project -- --ignored
```

单独验证下载安装需要网络，会在临时目录运行完整安装流程。

```bash
cargo test --release --manifest-path desktop/Cargo.toml installs_official_blender -- --ignored --nocapture
```

## 首版验收

本机已验证 Apple 芯片 Mac、Blender 4.5.17 LTS、Cycles CPU、640×360、1920×1080 和 3840×2160。测试覆盖损坏输入、失败重试、移动工程后重开、贴图打包与相机方向。5.x 仅做版本识别测试。桌面版暂不支持 GPU 渲染、时间线、视频或发布。详见[架构与路线图](../docs/design/local-studio.md)和 [#673](https://github.com/ChronoAIProject/chrono-metaverse/issues/673)。
