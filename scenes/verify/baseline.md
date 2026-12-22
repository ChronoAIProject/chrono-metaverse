# 第 349 版资源基线

工具入口是 node scenes/verify/baseline.mjs。它读取 .scene-audit/base.json，要求空间 chronoai-lobby、seq=349 和固定快照 SHA-256 93cc9e8e9074b8a8f21da508030c63faf972d0b4d885b176c902fb62ce299caf。模型和纹理优先从 scenes/marina-bay/assets 复用，缺失项通过正式站公开 API 只读下载到 .scene-audit/assets/<hash>.bin。写入使用临时文件后原子 rename，并在落盘前重算 SHA-256。

输出是 .scene-audit/manifest.json。其中 assets 记录模型、纹理和区块的路径、字节数、哈希、引用字段和来源。sourceOnly 保留原模型或材质校准等来源哈希，externalContent 标注地图、外部内容、直播和链接。公开 API 不发送凭据，也没有线上写入。

增量前运行 node scenes/verify/baseline.mjs --check。它会重新验证快照原文、调色板、实体编号、SDK verifyEntityRecordHash、清单和每项资源。seq、实体哈希或资源不一致时停止。四个 legacyNumberFormat 实体通过 SDK 兼容核验，它们保留服务器原始哈希，不被 JS 重算值覆盖。

完整验收命令如下：

    node scenes/verify/baseline.mjs --check
    node --test scenes/verify/baseline.test.mjs

故障测试覆盖截断资源、错误哈希、HTTP 302/404、超时、快照错版、重复实体、损坏调色板、清单篡改、符号链接、运行中替换快照、区块解压错误和外部来源标注。回滚只删除本次 official-api 资源并恢复 manifest 备份，.scene-audit/base.json 永不覆盖。
