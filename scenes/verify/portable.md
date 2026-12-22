# 第 349 版来源与离线交付

## 盘点

[逐文件表](inventory.md) 由 [inventory.mjs](inventory.mjs) 生成。[机器清单](inventory.json) 包含文件摘要、决策、模块导入、数据路径、可追溯的实体、模型与纹理引用、来源字段和外部服务。盘点直接编译 [作者目录](../authoring/index.json)，不读取本机快照或缓存。脚本盘点只解析源文件，不运行模型生成器，不接触凭据或发布接口。

在仓库根目录使用 Node 22、Git、Python 3.12 或更新版本和已构建的 TypeScript SDK。采纳新的源文件或作者数据时先审查变化，再重新生成并核对结果。

```sh
node scenes/verify/inventory.mjs
node scenes/verify/inventory.mjs --check
node --test scenes/verify/inventory.test.mjs scenes/verify/portable.test.mjs
```

CI 只需后两条命令。脚本数量或资源集合异常、用途缺失、生成结果过期均须先调查原因。文件表中的用途取自原模块说明或逐项登记。Python 的显式导入由标准库 AST 解析，JS 和 TS 导入由 SDK 安装的 TypeScript 解析。调用方传入的路径、运行时拼接路径和未归档的原照片可能无法从源码确定。

从 `assets[].references` 查使用资源的实体或扫描档位，按 `sources[].group`、`id` 和 `fields` 回到作者分组的 `props` 查看署名。没有来源字段的模型仅能追溯到实体、模型表或公开扫描。脚本里的显式编号和历史哈希可作检索线索，无法证明最终产物由该脚本生成。`sourceCatalog` 收录参考资料和配置里的网址，`dynamicDependencies` 单独列出运行时来源。

## 离线包

以 [公开基线](baseline.md) 的清单为唯一文件白名单。导出从同一空间的公开快照取节目和跳转地址，其余字段从作者目录编译，再与原始快照逐字段比较。包和还原目录均保留相对路径，包含以下数据。

- `.scene-audit/base.json` 和 `.scene-audit/manifest.json` 保留公开原文和校验信息。
- `scenes/marina-bay/assets/` 与 `.scene-audit/assets/` 按清单路径各存一份对应资源。同一哈希只保存一次。读取时以包根目录为基准解析 `assets[].path`。

生成和恢复目标必须是现有父目录下的新目录。传递整个目录时包含隐藏的 `.scene-audit`。校验和恢复只需 Node 和单独取得的受信任 [portable.mjs](portable.mjs)，不依赖 SDK、作者目录、原仓库、账号或网络。

```sh
node scenes/verify/portable.mjs export --out .scene-audit/portable-349
node scenes/verify/portable.mjs verify --package .scene-audit/portable-349
node scenes/verify/portable.mjs restore --package .scene-audit/portable-349 --target .scene-audit/portable-restored-349
node scenes/verify/portable.mjs verify --package .scene-audit/portable-restored-349
```

工具校验自身固定的清单摘要，再检查原文、路径、文件类型、长度和逐项 SHA-256。每次只处理一个资源，不重编码 GLB、颜色、法线或粗糙度贴图。写入独立暂存目录，再次验证后原子改名。失败时保留已有目录；回滚时让读取方继续使用上一个已验证目录。发现清单冲突时核对版本、候选差异和包的出处，不用收件包内自报的摘要替换可信值。

## 可复现边界

这份交付提供查看器所需的静态资源和快照。查看器、地图缓存、设备和浏览器另行准备。Esri、OneMap、OpenFreeMap 与外部矢量或三维瓦片仍需网络。GitHub 原始文件有固定提交和可变分支两类，固定提交仍无法保证服务可访问。YouTube 直播只保存配置，Telegram 只保存链接。事件历史、原始扫描、授权令牌、后台接口和本地私有工作区均不随包交付。未联网验收第三方内容，未重跑历史烘焙或截图。视觉验收需单独固定瓦片、时刻、相机、屏幕尺寸与设备，见 [画面验收](visual.md)。

## 行为与故障审计

| 风险 | 验收证据 |
|---|---|
| P1 文件与对应清单条目同时被删除 | [可信清单](portable.mjs) 固定原摘要。[离线测试](portable.test.mjs) 同时删除文件和条目，恢复必须失败。 |
| P1 导出夹带其他文件或失败时覆盖旧目录 | 白名单、严格目录比对和暂存复验。测试覆盖额外文件、符号链接、重复、越界、等长损坏、截断、缺件、旧目标与候选差异。 |
| P2 导入语法被误报为依赖，地图模板被归为本地链接 | [盘点测试](inventory.test.mjs) 校验跨行导入、类型、别名、模块说明、真实地图模板、外部内容、直播与跳转。 |
| P2 材质或模型依赖在迁移中丢失 | 按实际编译结果检查纹理各通道、模型和扫描引用，运行全量导出与独立恢复。 |

本次 `inventory.mjs --check` 核对 211 个脚本、25 个入口、638 个资源、35 条来源记录和 12 条外部引用。上面的 Node 测试通过 8 项。导出、校验和离线恢复均核对了 499 个模型与 139 个纹理，共 555327117 字节。
