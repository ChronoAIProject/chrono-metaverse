import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { transfer } from "./portable.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function fixture(t) {
  const audit = join(import.meta.dirname, "../../.scene-audit");
  await mkdir(audit, { recursive: true });
  const root = await mkdtemp(join(audit, "portable-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "checkout");
  const pack = join(root, "package");
  const restored = join(root, "restored");
  const scene = { spaceId: "fixture", seq: 1, at: "2026-01-01T00:00:00Z" };
  const base = JSON.stringify(scene);
  const index = ".scene-audit/manifest.json";
  const assets = [];
  const summary = { chunk: { count: 0, bytes: 0 } };
  for (const [kind, dir, suffix] of [
    ["model", "scenes/marina-bay/assets", "glb"],
    ["texture", ".scene-audit/assets", "bin"],
  ]) {
    const digest = hash(kind);
    const path = dir + "/" + digest + "." + suffix;
    await mkdir(join(source, dir), { recursive: true });
    await writeFile(join(source, path), kind);
    assets.push({
      path,
      source: kind === "model" ? "repository" : "official-api",
      verified: true,
      kind,
      bytes: kind.length,
      sha256: digest,
      hash: digest,
      references: ["first", "second"],
    });
    summary[kind] = { count: 1, bytes: kind.length };
  }
  const snapshot = {
    sha256: hash(base),
    bytes: base.length,
    localPath: ".scene-audit/base.json",
  };
  const manifest = { schemaVersion: 1, root: scene, snapshot, summary, assets };
  await writeFile(join(source, snapshot.localPath), base);
  await writeFile(join(source, index), JSON.stringify(manifest));
  await writeFile(join(source, ".scene-audit/unrelated"), "exclude-me");
  const pin = hash(JSON.stringify(manifest));
  const make = (overrides = {}) =>
    transfer({
      source,
      target: pack,
      exporting: true,
      pin,
      candidate: scene,
      ...overrides,
    });
  const verify = (target) => transfer({ source: pack, pin, target });
  return {
    root,
    source,
    pack,
    restored,
    scene,
    manifest,
    index,
    make,
    verify,
    pin,
  };
}

test("离线导出只复制公开清单内的去重资源和快照，恢复后可独立复核", async (t) => {
  const { make, verify, pack, restored, source, pin, manifest } =
    await fixture(t);
  const result = await make();
  assert.equal(result.assets, 2);
  await rm(source, { recursive: true });
  assert.deepEqual(await verify(restored), result);
  assert.deepEqual(
    await readdir(join(restored, ".scene-audit")).then((x) => x.sort()),
    ["assets", "base.json", "manifest.json"],
  );
  await writeFile(join(pack, manifest.assets[0].path), "xxxxx");
  assert.deepEqual(await transfer({ source: restored, pin }), result);
});

test("截断、等长损坏、遗漏、链接、清单删项和额外文件均阻止恢复", async (t) => {
  const { make, verify, pack, root, restored, index, manifest } =
    await fixture(t);
  await make();
  const file = join(pack, manifest.assets[1].path);
  await writeFile(file, "short");
  await assert.rejects(verify(restored), /字节数/);
  await writeFile(file, "x".repeat(manifest.assets[1].bytes));
  await assert.rejects(verify(restored), /SHA-256/);
  await rm(file);
  await assert.rejects(verify(restored), /缺少/);
  await symlink(join(pack, manifest.assets[0].path), file);
  await assert.rejects(verify(restored), /链接/);
  await rm(file);
  await writeFile(file, "texture");
  await writeFile(join(pack, "extra"), "extra");
  await assert.rejects(verify(restored), /额外文件/);
  await rm(join(pack, "extra"));
  await rm(file);
  manifest.assets.pop();
  await writeFile(join(pack, index), JSON.stringify(manifest));
  await assert.rejects(verify(restored), /SHA-256/);
  assert.deepEqual((await readdir(root)).sort(), ["checkout", "package"]);
});

test("拒绝不一致的编译候选、重复条目和伪造来源路径", async (t) => {
  const { make, scene, manifest, index, source } = await fixture(t);
  await assert.rejects(
    make({ candidate: { ...scene, anchors: [] } }),
    /编译结果/,
  );
  async function modified() {
    const data = JSON.stringify(manifest);
    await writeFile(join(source, index), data);
    return make({ pin: hash(data) });
  }
  manifest.assets.push(manifest.assets[0]);
  await assert.rejects(modified(), /重复/);
  manifest.assets.pop();
  manifest.assets[1].path = "../outside";
  await assert.rejects(modified(), /路径非法/);
});

test("来源损坏时清除暂存，拒绝覆盖已有目标或往包内写入", async (t) => {
  const { make, source, manifest, root, pack, verify } = await fixture(t);
  const file = join(source, manifest.assets[1].path);
  await writeFile(file, "invalid");
  await assert.rejects(make(), /SHA-256/);
  assert.deepEqual(await readdir(root), ["checkout"]);
  await writeFile(file, "texture");
  await make();
  await assert.rejects(make(), /拒绝覆盖/);
  await assert.rejects(verify(join(pack, "inside")), /恢复到包内/);
  await writeFile(join(pack, manifest.snapshot.localPath), "changed");
  await assert.rejects(verify(), /字节数|SHA-256/);
});
