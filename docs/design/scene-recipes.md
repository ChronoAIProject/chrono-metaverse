# 已发布场景的数据化与无损编辑

本篇记录 #716 第一阶段的局部编辑与恢复。第 349 版完整作者目录、离线重建、外景授权与全场验收见[完整场景交付](scene-delivery.md)。

## 问题和目标

跟踪工单 #716。正式站公开快照 chronoai-lobby 第 349 版包含 765 个实体。原入口根据本地清单重建整个外景。实测 653 条放置中有 33 条资源摘要与线上不同，并拟删除一条仍在使用的滨海南树冠。即使相同的步道公式，100 条物件在 JSON 往返时也有极小浮点差异。渲染相同无法证明没有写坏历史数据。

使用者需要更改参数后看到准确的影响范围，复用模板而无需修改查看器，且能够保留已有地块、手工编辑、资源、标签、锚点及巡演。保留目前的实体、形状、资产和发布协议。已有 GLB 作为资源引用保留。在线地图瓦片、直播流和随时间变化的事件独立于本次静态对照。

## 从验收倒推

| 交付条件 | 前置工作 | 工单和负责技能 |
| --- | --- | --- |
| 具备回滚证据和受控环境下的画面对照 | 全量字段比较、负对照、实测渲染及耗时 | #721 web-scene-realism、threejs-performance |
| 默认编辑不产生写操作 | 最新实体优先，验证看台、步道的生成和差异范围 | #719、#720 threejs-materials |
| 同一份声明可用于多个空间 | 校验模板、路线、点位、环境、作用域与冲突 | #718 threejs-performance、metaverse-scene-backup |
| 有可信的比较对象 | 固定来源、版本、资源和失败处理 | #717 metaverse-scene-backup |

依赖顺序为 #717 提供契约，#718、#719、#720 分工实现，#721 集成。每项验收条件和证据归对应子工单。发布、线上写入及与迁移无关的光照调优不在范围内。

## 数据流与边界

1. 构建时读取有版本的 JSON。按米记位置，角度沿用 SDK。模板引用来自当前空间的扩展层。物件 ID 与生成顺序稳定，碰撞、非法数值或超限时整批失败。
2. 路径与点位产生 SDK 实例，沿用空间模板的材质与包围盒算法。环境只允许修改白名单内的天空参数。步道负责复杂的分段铺装，看台在 Python 端生成模型。渲染器继续消费已物化的快照，不在每帧解释配置。
3. 区分首次建造与既有场景编辑。已有空间从最新快照开始，只应用显式声明的差异。对比旧参数生成物、新参数生成物和现有物件。相同参数沿用线上精确值，改动字段遇到人工冲突则失败。删除只可针对旧描述拥有且通过冲突检查的对象。未知成员不能靠前缀推断归属。
4. 室内花篮位和外景地块使用不同的建造目标。构建结果走原 SDK 校验、基于 baseSeq 的草稿、预览、发布流程。服务端负责权限和冲突。根快照或成员版本变化时重新计算差异。
5. 参数与模板版本跟代码一起归档，资源按内容哈希寻址。回放直接读历史快照。发布前可丢弃草稿。发布后以原快照的受影响记录生成反向差异，只在当前记录仍等于已验收结果时恢复，保留其他更改。

## 风险和验收口径

全场零差异按原始快照字段和资源摘要核验，不能用容差抹平再写。几何公式对照允许记录序列化误差，仅用于定位。固定机位记录设备、分辨率、场景范围、色彩与像素差异。多设备上的完全一致不作承诺。性能同时报告数据规模、耗时与渲染开销。任何缺失资源或未覆盖的区域要在验收记录中列出。

## 编辑入口

使用 Node 22.18 及以上版本。在仓库根目录执行 `npm ci --prefix sdk/typescript` 和 `npm run build --prefix sdk/typescript`。下面的编辑命令在 `scenes/marina-bay` 目录运行，需要工作区已拉取目标空间。首次建造从作者目录读取外景，范围由 `build/exterior.v1.json` 声明。两个编辑文件默认只有版本号。

| 用途 | 编辑文件 | 执行命令 |
| --- | --- | --- |
| 室内实体区 | build/office.edit.json | `node ../../sdk/typescript/dist/cli.js build --plot '' --script build/office.ts` |
| 外景地块 | build/exterior.edit.json | `npm run build` |
| 看台生成与绑定 | [看台说明](../../scenes/tide-arena/README.md) | 按看台生成流程检查本地模型和操作 |

下面的室内输入新增两个点位，沿用已有的地垫模板。数组为空的旧描述表示新增。未纳入这次描述的物件保持原值。

```json
{
  "version": 1,
  "before": { "version": 1, "items": [] },
  "after": {
    "version": 1,
    "items": [{
      "kind": "scatter",
      "template": "basket-slot-mat",
      "id": "extra-{n}",
      "points": [[3.3, 0.001, 4.7], [3.3, 0.001, 5.4]]
    }]
  }
}
```

## 第 349 版验收记录

固定专家团队分别负责资源基线、滨水几何、看台生成和渲染验收。主工单 [#716](https://github.com/ChronoAIProject/chrono-metaverse/issues/716) 收录子工单、技能和验收证据。新增上游兼容项 #722，保留 SDK 写入规则。用外部技能 [test-gap-audit](https://github.com/github/awesome-copilot/tree/main/skills/test-gap-audit) 复查后补充了磁盘恢复、重复写入、权限边界和负对照。原始响应与验证输出留在本地 `.scene-audit`。

| 检查命令 | 实测结果 |
| --- | --- |
| `node scenes/verify/baseline.mjs --check` | 原始快照 SHA-256 为 `93cc9e8e9074b8a8f21da508030c63faf972d0b4d885b176c902fb62ce299caf`。765 个实体、499 个模型、139 张纹理均通过校验。资源共 555327117 字节 |
| `npm test --prefix sdk/typescript` | 509 项通过。原有 4 条历史舍入差异可按整条记录只读验证 |
| 上述 Node 离线测试 | 20 项通过。包括 SDK 生成真实构建清单、保存和恢复、重复写入拒绝、资源损坏和手工冲突 |
| `node scenes/verify/migration.mjs` | 默认零操作。203 条步道记录、1930 个部件。钢材、栏杆间距、石段、色带、天空和地垫六组编辑均验证了幂等和反向恢复。保留 33 个已变资源和清单外树冠 |
| `ARENA_BASE=.scene-audit/base.json uv run --script scenes/tide-arena/test_build.py` | 五组通过。完整对照需要保留测试指定的旧提交。默认复用 13 个实体、1108 个座位。显式重建的 9 个模型与线上逐字节一致，两个楼体过渡投影和镜像保留旧算法时与线上人工修订有差异。请审阅这三个候选，默认路径不会写回 |
| `node scenes/verify/visual.mjs --self-test` 和 `node scenes/verify/visual.mjs` | Apple M3 Ultra、Chrome 159、Three r184，步道、地垫和看台 5 个机位。桌面及模拟移动共 10 帧、6253800 个像素零差异。移除目标物件后每帧检出 12006 至 283148 个变化像素。桌面与模拟移动帧间隔 P95 在最终验收时均为 16.7 毫秒 |

画面结论只覆盖 245 个实体与一个模板组成的静态子场景。未在真实移动设备或线上做发布演练。场景中其他既有模型和离线建模程序继续按资源引用保留，未全部改写成参数化几何。

- `before` 对应上一次发布的布局，省略时室内采用 `office.v1.json`，外景采用 `sky.v1.json`。`after` 是整组目标布局，缺少曾经拥有的物件会请求删除。发布后归档本次描述，下次用作旧值。序号按顺序分配，跨版本保持分组与编号区间稳定。
- `repeat` 按三维折线和 `spacing` 间距布点，`align` 控制是否沿线转向。`scatter` 使用指定位置。`start` 与 `digits` 控制编号。单份通用描述最多生成 4096 个实例。环境支持 `sky.yaw`、`sky.airHalfDistance` 与 `sky.cloudDriftRate`，禁止新增或删除环境。
- 步道使用外景编辑文件的 `waterfront.before` 和 `waterfront.after`，分别为旧、新完整步道配置，默认旧值来自 `waterfront.v1.json`。例如调整 `materials.steel.metalness` 只会修改栏杆。岸线和测站仍来自 `context.json`。
- 如需在已有空间采纳本地模型，外景编辑文件可加 `catalog` 数组。每项包含目标 `id` 及 `before`。后者是审核过的旧实体完整记录，新增时为 null。按整条实体替换，需核对所有人工属性与引用。未知、重复或冲突编号会被拒绝。
- SDK 的 `verifyEntityRecordHash` 兼容历史 Rust 浮点等距舍入，按整条记录校验，保留原始摘要。仅在步道增量编辑中对齐根位置、缩放及子件材质偏移的浮点末位，实际修改冲突会被拒绝。默认候选验证不使用容差。

## 恢复

核对 `out/result.json` 的区域、变更和基础版本，在下一次拉取覆盖工作区之前保存恢复清单。清单含原始记录，仅留在本地。以下以外景为例，路径相对 `scenes/marina-bay`，需要已创建的本地核验目录。

```sh
node ../recipes/recovery.mjs ../../.scene-audit/change-001.json
```

发布前可以丢弃草稿。发布后先重新拉取，按原区域生成反向操作。室内追加 `--plot ''`。空间、版本、区域或任一目标当前值不符时停止。仅支持纯扩展层物件变更，模板定义、模型及贴图需要保留。反向构建仍要走现有草稿与预览流程。

```sh
SCENE_RECOVERY=../../.scene-audit/change-001.json node ../../sdk/typescript/dist/cli.js build --script ../recipes/recovery.mjs
```

## 验收命令

以下在仓库根目录运行。基线来自正式站公开接口的第 349 版原始响应。先按[基线说明](../../scenes/verify/baseline.md)准备 `.scene-audit/base.json` 和本机资源，缺失或校验失败时停止。外部流式地图、直播和事件历史独立于离线资源清单。渲染所需浏览器、依赖及覆盖范围见[画面验收](../../scenes/verify/visual.md)。

```sh
npm run typecheck --prefix scenes/marina-bay
node --test scenes/recipes/*.test.mjs scenes/marina-bay/build/waterfront.test.mjs scenes/verify/baseline.test.mjs
node scenes/verify/baseline.mjs
node scenes/verify/migration.mjs
node scenes/verify/visual.mjs --self-test
node scenes/verify/visual.mjs
```
