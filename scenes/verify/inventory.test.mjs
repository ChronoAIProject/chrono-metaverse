import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import {
  buildInventory,
  inventoryOutputs,
  moduleImports,
  pythonModules,
} from "./inventory.mjs";

const inventory = buildInventory();
const item = (file) =>
  inventory.items.find((row) => row.path === "scenes/" + file);

test("离线作者目录覆盖全部脚本、构建入口和运行资源", () => {
  const { scope, assets, candidate, items } = inventory;
  const scripts = readdirSync(
    new URL("../marina-bay/scripts/", import.meta.url),
  )
    .filter((file) => /\.(py|mjs)$/.test(file))
    .sort();
  assert.equal(scope.scriptCount, 211);
  assert.deepEqual(
    items
      .filter((row) => row.path.includes("/scripts/"))
      .map((row) => row.path.split("/").at(-1)),
    scripts,
  );
  assert.equal(candidate.entityCount, 765);
  assert.equal(new Set(items.map((row) => row.path)).size, items.length);
  for (const x of items) {
    assert.ok(x.purpose.length > 8 && !x.purpose.startsWith("///"), x.path);
    assert.ok(x.category && x.reason && x.replacement && x.disposition, x.path);
    assert.ok(
      x.dependencies.every((d) => d && d !== "type" && !/\s/.test(d)),
      x.path,
    );
  }
  assert.match(item("tide-arena/build.py").purpose, /看台/);
  assert.equal(
    item("marina-bay/scripts/upload-models.mjs").disposition,
    "隔离",
  );
  assert.ok(
    item("recipes/scene.mjs") &&
      item("authoring/index.json") &&
      item("marina-bay/build/main.ts"),
  );
  assert.equal(assets.length, 638);
  assert.equal(new Set(assets.map((a) => a.hash)).size, 638);
  assert.equal(assets.filter((a) => a.kind === "model").length, 499);
  assert.ok(assets.every((a) => a.references.length > 0));
  for (const role of [".texture", ".normalMap", ".roughnessMap"]) {
    assert.ok(
      assets.some(
        (a) =>
          a.kind === "texture" &&
          a.references.some((ref) => ref.endsWith(role)),
      ),
    );
  }
  assert.ok(
    assets.some(
      (a) =>
        a.model && a.sources.some((owner) => owner.fields.includes("来源地址")),
    ),
  );
  assert.equal(inventory.sourceOnly.length, 35);
});

test("只按导入语法解析依赖，保留 PEP 723 后的模块说明", () => {
  assert.deepEqual(
    moduleImports(
      "test.ts",
      [
        "import type { Test } from 'types';",
        "import assert from 'node:assert/strict';",
        "import { a,\n b } from './helpers.js';",
        "await import(web.resolve('pbf'));",
        "// import wrong from 'ignored'",
      ].join("\n"),
    ),
    ["./helpers.js", "node:assert/strict", "pbf", "types"],
  );
  const source =
    '# /// script\n# ///\n"""看台"""\nimport numpy as np, os\nfrom PIL import Image';
  assert.deepEqual(pythonModules([source]), [
    { deps: ["PIL", "numpy", "os"], purpose: "看台" },
  ]);
});

test("动态来源按实际配置分类，瓦片模板保留，版权链接与本地示例不参与", () => {
  const { dynamicDependencies: records, sourceCatalog } = inventory;
  assert.equal(records.length, 12);
  assert.equal(
    records.filter((r) => r.kind === "map" && r.url.includes("{z}")).length,
    3,
  );
  assert.equal(records.filter((r) => r.kind === "content").length, 5);
  assert.equal(records.filter((r) => r.kind === "liveScreen").length, 2);
  assert.equal(records.filter((r) => r.kind === "link").length, 2);
  for (const item of records.filter((r) =>
    ["liveScreen", "link"].includes(r.kind),
  )) {
    assert.equal(item.sourceRef, "api:" + item.kind + ":" + item.id);
    assert.equal(item.domain, "space-api");
    assert(!Object.hasOwn(item, "url"));
  }
  assert.ok(records.some((r) => r.boundary.includes("可变分支")));
  assert.ok(
    records.every(
      (r) => !/localhost|127\.0\.0\.1|copyright|creativecommons/.test(r.url),
    ),
  );
  assert.ok(
    sourceCatalog.some(
      (x) =>
        x.path.endsWith("programs.json") &&
        x.urls.some((u) => u.includes("copyright")),
    ),
  );
});

test("机器清单和逐文件表能逐字节重建", () => {
  for (const [name, text] of Object.entries(inventoryOutputs(inventory))) {
    assert.ok(
      readFileSync(new URL(name, import.meta.url), "utf8") === text,
      name + " 过期",
    );
  }
});
