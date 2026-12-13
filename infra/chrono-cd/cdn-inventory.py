"""仅在 staging 应用内执行。按公开读接口的 assetRefs 边界盘点，禁止输出空间、密钥或连接信息。"""
import hashlib
import json
import os
import re
import threading

from pymongo import MongoClient


def inventory(database):
    hashes = sorted(database.assetRefs.distinct("hash"))
    if not all(re.fullmatch("[a-f0-9]{64}", value) for value in hashes):
        raise ValueError("invalid assetRefs hash")
    records = []
    for offset in range(0, len(hashes), 100):
        batch = hashes[offset:offset + 100]
        files = database["assets.files"].find(
            {"filename": {"$in": batch}}, {"filename": 1, "length": 1, "_id": 0}
        )
        sizes = {item["filename"]: item["length"] for item in files}
        records.extend([key, sizes[key]] for key in batch)
    return records


def report():
    with MongoClient(os.environ["MONGODB_URI"], serverSelectionTimeoutMS=20000) as client:
        rows = inventory(client[os.environ["MONGODB_DATABASE"]])
    checksum = hashlib.sha256()
    for offset in range(0, len(rows), 64):
        data = json.dumps(rows[offset:offset + 64], separators=(",", ":"))
        checksum.update(data.encode())
        print("CDN_BATCH", offset, data, flush=True)
    print("CDN_DONE", len(rows), sum(r[1] for r in rows), checksum.hexdigest(), flush=True)


if __name__ == "__main__":
    try:
        report()
    except Exception as exc:
        print("CDN_ERROR", type(exc).__name__, flush=True)
    # 单次任务，等待运维撤下临时容器，避免常驻服务自动重启后重复查询。
    threading.Event().wait()
