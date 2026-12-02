# 花穹与云雾林屋面

两张图取自新加坡土地管理局 OneMap 正射影像第 20 级。裁切范围以第 18 级全球像素坐标记录在相邻的 `garden-conservatory-arches.json`，换算到第 20 级时每个坐标乘四。两张图分别与原模型贴图配准，再按原有玻璃色调校准。Map Data © Singapore Land Authority / OneMap。[OneMap](https://www.onemap.gov.sg/)

运行 `scripts/bake-conservatory-arches.py` 会沿用模型原有的东西向曝光，从配准后的图补回玻璃分格。拱架投影下被遮住的玻璃颜色按相邻玻璃估计。拱架的可见亮度由模型中的钢构绘制。
