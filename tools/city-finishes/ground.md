# 城市地面材质

在仓库根目录使用已下载的第 349 版资产和清单运行。脚本读取 `.scene-audit/base.json` 与 `.scene-audit/manifest.json`，逐个核验输入的 SHA-256。浮尔顿车道还读取仓库中的 `scenes/marina-bay/references/marina-centre-roads/asphalt-*.jpg` 和 `web/src/assets/geography/turf-*.webp`。无需运行早期试铺脚本。

```sh
uv run --script tools/city-finishes/ground.py --repeat
uv run --script tools/city-finishes/ground_test.py -v
```

- `ground.v1.json` 以实体编号和原材质名称配对。地面和附属材质按用途分别指定线性颜色倍率、法线强度和粗糙度。混有树皮、叶片、枝干或灌木的 GLB 整体排除。树穴仅指地面土壤。
- 浮尔顿路按原始三角面栅格化标线和路面，计算轮迹与边缘遮蔽，使用附加的 `TEXCOORD_1` 对齐。沥青、普通标线与公交线保留原来的色彩倍率。原人行道三组材质共用的遮蔽图和第二套 UV 保持不变。
- 已有扫描纹理按材质调整响应。缺图时从底色中提取局部高频，仅估算微表面，未贴图的表面使用确定性的颗粒纹理。粗糙度使用绿色通道，法线为切线空间。补图继承原 UV 变换和采样器。没有可用坐标的标线和小型街具另配米制 UV，保留原通道。
- 结果位于 `.scene-audit/upgrade/ground/`。`assets.json` 直接映射实体编号到仓库相对路径，`report.json` 记录原始与生成摘要、字节数、模型局部包围盒、快照边界和选中材质。构建先在该目录内暂存，通过校验后替换产物。原始资产始终保留。
- `--repeat` 从相同输入重新烘焙并逐字节比较。测试复核原始流、遮蔽、材质名与槽位、节点层级、模型包围盒、贴图可解码性及有效纹理坐标，并对损坏输入和植被混入做故障测试。正式集成还需检查目标设备的街面、桥面及远景表现。
