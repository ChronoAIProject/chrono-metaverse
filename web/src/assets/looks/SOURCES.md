# 首页空间样片

本目录 7 张 WebP 均由本项目的本地演示前厅渲染生成。房间和家具来自 `../../fixtures/lobby.ts`，模型与贴图由 `../../fixtures/assets.ts`、`../../fixtures/glb.ts` 和 `../../fixtures/png.ts` 生成。原始扫描样式使用 `../../fixtures/scanModel.ts` 基于同一房间生成的模拟扫描。样片不含用户空间、真实扫描数据或外部图库图片。

文件名对应 `?look=` 参数。前六种样式定义在 `../../core/styles.ts`，前厅专属的 `minimal-office` 定义在 `../../fixtures/lobby.ts`。

- `raw-scan.webp`、`arch-realistic.webp`、`voxel-blocks.webp`
- `maquette.webp`、`blueprint.webp`、`night-neon.webp`
- `minimal-office.webp`

采集时运行 `npm run dev:fixtures`，使用 1024×864 的 Chrome 窗口从首页打开对应样式，剖切高度设为 1.35 米。隐藏控件与标签，截取画布上距 32 像素的 1024×698 区域，缩放到 528×360，以 0.88 质量编码成 WebP。
