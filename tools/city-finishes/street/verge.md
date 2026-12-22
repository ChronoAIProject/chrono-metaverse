# 浮尔顿车道绿带与人行道衔接

## 复建及验证

在仓库根目录运行。入口需要本地已构建的 TypeScript SDK、Node、uv 和已缓存的 Blender Python 环境。主脚本使用 Python 3.12 以上，自动调用独立的 Python 3.11 离线脚本 `verge_blender.py`，依赖 `bpy==4.5.17` 和 `numpy<2`。两者通过标准输入和输出传递几何数据，全程使用 CPU。

    uv run --script tools/city-finishes/street/verge.py --repeat
    uv run --script tools/city-finishes/street/verge_test.py -v

第一条命令会生成本地文件，并在写入前重复构建、逐字节比较。冻结后的复核只运行第二条命令，测试在内存中重建，失败演练使用单独的临时目录。

脚本读取 `.scene-audit/upgrade/candidate.json` 和 `files.json`，核对候选摘要、实体绑定与源 GLB 摘要。输出位于 `.scene-audit/street/verge/`，当前清单仅保留两件冻结 GLB。 `report.json` 的 `report[id].source` 和 `report[id].result` 是输入、输出的 SHA-256。替换清单前通过仓库 `validateAsset` 调用 SDK 的 `checkAsset` 和 `modelFitsEntity`。回退时按 `source` 从原 `files.json` 取回两个源文件。测试通过 `rehearse` 在内存演练应用和撤销两项资产变更。

## 网页使用的材质与几何

- `verge.v1.json` 控制六个材质槽的 sRGB 调色、线性底色系数、法线强度或遮蔽强度。提亮柏油与花岗岩，草色较原图偏暖，降低路缘反差。保留原粗糙度纹理、步道及车辙遮蔽图、标线与树穴。步道石板的遮蔽强度降至 0.38，保留遮蔽变化。
- 原草地三角形不共享顶点。先在局部 XZ 平面求并集得到六块草岛，再按边界与树穴距离生成一张 384 × 2048 的低频接触遮蔽图，独立使用 `TEXCOORD_1`，不叠加共面阴影网格。
- 使用种子 739 在草岛边缘选取 360 个落点。每片落叶必须处于同一个原草面三角形内，按三角形平面插值得到高程，并按两实体的中心与偏航换算树穴禁入范围。Blender BMesh 抬升叶尖 7 毫米，下压叶脉中点 0.58 毫米，左右翼错开 1.2 毫米，更新分侧法线。每片 8 个顶点、4 个三角形，折痕处两侧共用位置、分开法线。所有落叶合成一个不透明图元，复用原路缘槽位与顶点色。
- BMesh 构建深 4.2 毫米的圆角接缝截面，将截面高度与斜率按每像素 8 次采样合入两件 GLB 的路缘底色和切线法线。沿原有 UV 的 V 轴每 1.04 米或 1 米重复。接缝是材质效果，尺寸与落叶均为视觉估算。
- 原几何、索引、UV、节点及材质槽顺序保持不变。落叶和接缝数据直接保存在 GLB 中，无需网页端新增着色器或加载 Blender。

## 冻结版本验证结果

| 实体 | 三角形总数 | 新增三角形 | 文件字节 | 字节变化 |
| --- | ---: | ---: | ---: | ---: |
| `bay.fullerton-carriageways` | 6037 | 1440 | 2515212 | +257176 |
| `bay.fullerton-road-sidewalk` | 475 | 0 | 795256 | −307256 |

两件合计减少 50080 字节。Blender 4.5.17 LTS 重新导入所得三角形数与 SDK 一致。落叶距原草面 1.17 至 14.184 毫米，距最近树穴边缘 0.429 米，与柏油和路缘投影无交叠。测试还核验了原始数据流、包围盒、法线、受保护区域、资源预算、错误输入和校验失败时原清单保留。

参考上轮 avenue、arcade、crossing、terrace、neighbours 及本轮 shop 机位。冻结文件的网页同机位复拍和移动时闪烁检查由负责人统一执行，本脚本不运行浏览器或 GPU。
