# 浮尔顿步道、花篮位与星潮看台视觉回归

在仓库根目录运行。使用 web 锁文件中的 Vite、Three 和 Playwright，默认启动本机 Chrome。可以用环境变量 `VISUAL_CHANNEL=chromium` 指定 Playwright 已安装的 Chromium。

```sh
npm ci --prefix web --no-audit --no-fund
node scenes/verify/visual.mjs --self-test
node scenes/verify/visual.mjs
```

自测使用 `.scene-audit/base.json` 和 `.scene-audit/manifest.json`。正式对比还需要同一公开快照格式的 `.scene-audit/candidate.json`。浏览器请求在本机拦截，按清单的相对路径读入资源，验证字节数与 SHA-256。两种运行分别将 PNG 和 `report.json` 写入 `.scene-audit/visual-self-test/` 和 `.scene-audit/visual/`。

## 取景和判据

- 取第 349 版浮尔顿滨水步道 203 个实体、8 个邻近模型与天空，加入室内 18 个花篮位、地垫模板、附近陈设和星潮四侧看台、基面与投影。沿用 `loadScene`、`selectViewForStyle` 和 `SceneView`。步道属于扩展区，使用 `extended` 模式及各快照的默认样式。
- 使用 Chrome 桌面 1280×720 和移动模拟 390×844，DPR 为 1。顺行、回望、临栏、花篮位、东看台均用 50° 垂直视场，眼高约 1.62 米。按帧传入场景时间 0，启用减少动态效果。抛光地面按 100 毫秒间隔刷新反射，仅在同步截图绘制期间固定其计时源。报告记录实测相机和投影矩阵。
- 每个机位隐藏场景内容再重绘，至少 10% 的像素须随内容变化。恢复后逐像素相等，并检查资源完成状态、WebGL 错误与浏览器错误。自测在独立页面重放基线，再从内存副本移除 92 段栏杆、18 个花篮位地垫和东看台，每个机位须检出超过 100 个变化像素。
- 正式对比逐像素检查 RGBA，任何差异均失败。同时核对相机、实际加载资源、绘制调用、三角形、几何体、纹理与程序数。跨设备或跨浏览器版本的截图不可混用。

## 计时和边界

`bundleMs` 是 Vite 构建验证入口的耗时。`buildMs` 从解析场景开始计至查看器生成网格并装入场景，`readyMs` 还包括等待模型与贴图。顺行机位预热 8 帧，连续采样 60 个原生 requestAnimationFrame 间隔。单独记录主线程提交耗时、帧间隔的均值与 P95、FPS。读像素和编码 PNG 在计时窗口外。`deltaMs` 记录重放或候选减去基线的差值，短时计时只作观察。

仅验证本地 WebGL 子场景。去掉外部流式地图后，水面、远岸及部分地表留空。未覆盖其他空间、DOM 叠层、交互、机位之间的动画、真机性能或独立 GPU 耗时。字段完整性及迁移回滚由其他检查覆盖。
