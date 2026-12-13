# Chrono Studio

面向 Apple 芯片 Mac 的离线工作室，目标系统为 macOS 14 及以上。需求、边界和迭代安排见[架构与路线图](../docs/design/local-studio.md)，任务见 [#673](https://github.com/ChronoAIProject/chrono-metaverse/issues/673)。

## 载入在线空间

点击「在线空间」，选择一个 staging 空间或输入公开空间编号。无需登录，应用只请求公开版本。导入完成后项目名包含来源编号和版本号，重开时优先恢复上一次选择。离线查看和 Blender 渲染只用本地副本。再次载入会按当时版本新建项目并保留旧副本。

本地副本包含静态模型、几何和贴图。实时事件、第三方动态地图与流式远景不会保存在 GLB 中。组合空间会下载各成员用到的资源，耗时、显存和磁盘占用取决于场景大小。导入阶段可取消，保存阶段请等写入完成。协议、容量和回退步骤见[在线空间设计](../docs/design/studio-online.md)。

## 第一次出图

1. 双击 `Chrono Studio.app`，在「松影会客厅」里拖动旋转，滚轮缩放。工具栏可平移、显示三分线和复位。右侧调垂直视角，取景框固定为 16:9。
2. 也可选「导入 GLB」打开自己的模型。请使用来自可信来源的静态网格，GLB 2.0 单文件最大 256 MiB，图片与缓冲区都要放入二进制区。外置纹理、URI、分离的 glTF、点云和依赖额外解码器的压缩模型不在本版支持范围内。应用会建立独立副本。重新启动后从左上角切换项目。
3. 应用检测 `/Applications/Blender.app`、`~/Applications/Blender.app` 和工作室私有引擎。优先复用官方签名的 4.5 或 5.x。没有兼容版本时点击「安装 Blender」，确认后从官方站点下载约 312 MB 的 4.5.17 LTS，校验摘要和签名后安装。首装需联网，安装期间预留约 3 GB 空间。失败后可重试，也可以自行安装官方版，再点版本旁的刷新按钮。
4. 先选「预览」试拍，确定构图后选高清或 4K，点击「渲染当前镜头」。Cycles 使用 CPU，耗时取决于模型和设备。当前一次运行一个任务，尚不支持中途取消，完成前请保持应用打开。
5. 从渲染记录打开图片，选择「输出目录」取得 `render.png` 和 `scene.blend`。也可以「在 Blender 中打开」继续编辑。手工改动工程不会反写到 GLB。每次导出都保留自己的工程和镜头，工作室的临时视角没有自动保存。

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

本机已验证 Apple 芯片 Mac、Blender 4.5.17 LTS、Cycles CPU、640×360、1920×1080 和 3840×2160。测试覆盖损坏输入、失败重试、移动工程后重开、贴图打包与相机方向。5.x 仅做版本识别测试。时间线、GPU 渲染、光照烘焙、视频和发布在后续路线图中。
