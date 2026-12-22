import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

// 清单摘要随受信任的工具分发。校验和恢复只依赖 Node。
const project = resolve(import.meta.dirname, "../..");
const defaultPack = join(project, ".scene-audit/portable-349");
const manifestPath = ".scene-audit/manifest.json";
const snapshotPath = ".scene-audit/base.json";
export const manifestHash =
  "d55988c6c0e10aa4c7d5f3f856b52db2861dee019b3f5ce1ce589e6e692a3e77";
const sha = (data) => createHash("sha256").update(data).digest("hex");

function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

async function checkedFile(root, path, hash, size) {
  const file = join(root, path);
  const info = await lstat(file);
  requireValid(
    info.isFile() && (await realpath(file)) === file,
    "不允许符号链接 " + path,
  );
  requireValid(size === undefined || info.size === size, "字节数不符 " + path);
  const bytes = await readFile(file);
  requireValid(sha(bytes) === hash, "SHA-256 不符 " + path);
  return bytes;
}

function validateIndex(manifest) {
  const { assets, summary, snapshot, root } = manifest;
  requireValid(
    manifest.schemaVersion === 1 &&
      snapshot.localPath === snapshotPath &&
      Array.isArray(assets) &&
      assets.length,
    "缺少基线资源",
  );
  const seen = new Set();
  let bytes = 0;
  for (const asset of assets) {
    const { hash, path, kind } = asset;
    requireValid(
      typeof hash === "string" &&
        /^[a-f0-9]{64}$/.test(hash) &&
        asset.sha256 === hash &&
        asset.verified === true &&
        ["model", "texture"].includes(kind) &&
        Number.isSafeInteger(asset.bytes) &&
        asset.bytes > 0,
      "非法资源记录 " + hash,
    );
    requireValid(!seen.has(hash), "资源重复 " + hash);
    seen.add(hash);
    const legal =
      asset.source === "repository"
        ? ["glb", "png", "webp", "jpeg", "jpg", "bin"].some(
            (ext) => path === "scenes/marina-bay/assets/" + hash + "." + ext,
          )
        : asset.source === "official-api" &&
          path === ".scene-audit/assets/" + hash + ".bin";
    requireValid(legal, "资源路径非法 " + path);
    bytes += asset.bytes;
  }
  for (const kind of ["model", "texture", "chunk"]) {
    const items = assets.filter((asset) => asset.kind === kind);
    requireValid(
      summary[kind].count === items.length &&
        summary[kind].bytes === items.reduce((n, item) => n + item.bytes, 0),
      "资源统计不符 " + kind,
    );
  }
  return {
    ...root,
    assets: seen.size,
    bytes,
    models: summary.model.count,
    textures: summary.texture.count,
  };
}

async function exactTree(dir, paths) {
  const pending = new Set(paths);
  async function visit(prefix) {
    for (const entry of await readdir(join(dir, prefix), {
      withFileTypes: true,
    })) {
      const path = prefix + entry.name;
      if (entry.isDirectory() && paths.some((p) => p.startsWith(path + "/")))
        await visit(path + "/");
      else
        requireValid(
          entry.isFile() && pending.delete(path),
          "包内有额外文件或链接 " + path,
        );
    }
  }
  await visit("");
  requireValid(!pending.size, "包内缺少文件 " + pending.values().next().value);
}

// 源工作区按白名单导出，包和恢复结果要求文件集合完全一致。
export async function transfer({
  source,
  target,
  exporting = false,
  pin = manifestHash,
  candidate,
}) {
  const dir = await realpath(source);
  const raw = await checkedFile(dir, manifestPath, pin);
  const manifest = JSON.parse(raw);
  const summary = validateIndex(manifest);
  const base = await checkedFile(
    dir,
    snapshotPath,
    manifest.snapshot.sha256,
    manifest.snapshot.bytes,
  );
  const snapshot = JSON.parse(base);
  requireValid(
    snapshot.spaceId === summary.spaceId &&
      snapshot.seq === summary.seq &&
      snapshot.at === summary.at,
    "快照与清单版本不符",
  );
  if (candidate)
    requireValid(
      isDeepStrictEqual(snapshot, candidate),
      "作者数据编译结果与基线不符",
    );
  if (!exporting)
    await exactTree(dir, [
      manifestPath,
      snapshotPath,
      ...manifest.assets.map((x) => x.path),
    ]);

  const out = target && resolve(target);
  let stage;
  async function save(path, data) {
    await mkdir(dirname(join(stage, path)), { recursive: true });
    await writeFile(join(stage, path), data, { flag: "wx" });
  }
  try {
    if (out) {
      const exists = await lstat(out).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      requireValid(!exists, "目标已存在，拒绝覆盖 " + out);
      const parent = await realpath(dirname(out));
      requireValid(parent === dirname(out), "目标父目录是符号链接");
      requireValid(
        exporting || (!parent.startsWith(dir + "/") && parent !== dir),
        "拒绝恢复到包内",
      );
      stage = await mkdtemp(out + ".partial-");
      await save(snapshotPath, base);
      await save(manifestPath, raw);
    }
    // 逐件读取并写出刚刚验证的缓冲区，不用硬链接共享源文件。
    for (const asset of manifest.assets) {
      const bytes = await checkedFile(dir, asset.path, asset.hash, asset.bytes);
      if (stage) await save(asset.path, bytes);
    }
    if (stage) {
      await transfer({ source: stage, pin });
      await rename(stage, out);
      stage = undefined;
    }
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true });
  }
  return {
    ...summary,
    manifestSha256: pin,
    snapshotSha256: manifest.snapshot.sha256,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      package: { type: "string" },
      target: { type: "string" },
    },
  });
  const [command] = positionals;
  requireValid(positionals.length === 1, "需要 export、verify 或 restore");
  let result;
  if (command === "export") {
    requireValid(!values.target && !values.package, "export 使用 --out");
    const { compileScene, runtimeFromSnapshot } =
      await import("../recipes/scene.mjs");
    const snapshot = JSON.parse(
      await readFile(join(project, snapshotPath), "utf8"),
    );
    const candidate = compileScene(
      join(project, "scenes/authoring/index.json"),
      { runtime: runtimeFromSnapshot(snapshot) },
    );
    result = await transfer({
      source: project,
      exporting: true,
      target: values.out ?? defaultPack,
      candidate,
    });
  } else {
    requireValid(
      !values.out &&
        ((command === "verify" && !values.target) ||
          (command === "restore" && values.target)),
      "使用 verify --package 目录 或 restore --package 目录 --target 新目录",
    );
    result = await transfer({
      source: values.package ?? defaultPack,
      target: values.target,
    });
  }
  console.log(JSON.stringify({ command, ...result }));
}
