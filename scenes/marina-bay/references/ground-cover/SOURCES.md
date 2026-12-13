# 滨海湾草地扫描素材

修剪草坪采用 Grass Ground，滨海中心和滨海步道的种植带采用 Leafy Grass，浮尔顿路分车带采用 Sparse Grass。扫描来自 Poly Haven，按 CC0 分发。草类选择和现场覆盖程度为视觉估计。站点的草坪底色、种植范围和大尺度明暗沿用已有的采样。每组的颜色、法线和粗糙度使用相同取样坐标。

- [Grass Ground](https://polyhaven.com/a/grass_ground)
- [Leafy Grass](https://polyhaven.com/a/leafy_grass)
- [Sparse Grass](https://polyhaven.com/a/sparse_grass)

## Compacted aggregate

The north bank uses a three-metre scan of gravel and exposed soil. The Marina Centre yard uses a two-metre scan with finer gravel. Both use the CC0 colour, OpenGL normal and roughness maps. The 768 px colours and 512 px surface maps share one orientation.

- Gravel Ground 01 has a transfer curve in the distributed normal PNG. Decode the components using its 0.45455 gamma, resize in linear space and normalize the vectors. The resulting median tangent direction is approximately (−0.01, −0.02, 0.98). [Gravel Ground 01](https://polyhaven.com/a/gravel_ground_01)
- Gravel Floor 02 has neutral tangent components in its original normal image. [Gravel Floor 02](https://polyhaven.com/a/gravel_floor_02)


## Esplanade Park lawn colour

The camera-height lawn and adjoining stone have different blue-to-green ratios in reference photographs of Connaught Drive, the Cenotaph and the Lim Bo Seng Memorial. The mapped ground scan uses linear RGB gains of 1, 1.01153 and 0.466516. The green gain preserves the mean Rec. 709 luminance of the scan after reducing blue by 1.1 stops. The map already blends this sample by lawn coverage and view distance. The vector ground has its own survey calibration.

[Esplanade Park, NParks](https://www.nparks.gov.sg/visit/parks/park-detail/esplanade-park)
