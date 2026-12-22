import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { compileScene } from "../recipes/scene.mjs";
import { collectReferences, pin } from "./baseline.mjs";

const ts = createRequire(
  new URL("../../sdk/typescript/package.json", import.meta.url),
)("typescript");
const root = resolve(import.meta.dirname, "../..");
const scripts = "scenes/marina-bay/scripts";
const authoring = "scenes/authoring";
const indexPath = authoring + "/index.json";
const read = (path) => readFileSync(join(root, path), "utf8");
const sha = (text) => createHash("sha256").update(text).digest("hex");
const sorted = (values) => [...new Set(values)].sort();

function files(dir) {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap((entry) => {
      const path = dir + "/" + entry.name;
      if (entry.isDirectory())
        return ["__pycache__", "node_modules", ".venv", "out", "dist"].includes(
          entry.name,
        )
          ? []
          : files(path);
      return /\.(?:py|m?[jt]s|cjs|sh)$/.test(path) ? [path] : [];
    })
    .sort();
}

// 只解析语法，不执行历史脚本或导入其依赖。
export function pythonModules(sources) {
  const parser = `
import ast, json, sys
def analyze(src):
    tree = ast.parse(src)
    deps = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            deps.update(alias.name for alias in n.names)
        if isinstance(n, ast.ImportFrom) and n.module and n.module != '__future__':
            deps.add('.' * n.level + n.module)
    doc = ast.get_docstring(tree) or ''
    return dict(deps=sorted(deps), purpose=doc.partition(chr(10))[0])
print(json.dumps([analyze(s) for s in json.load(sys.stdin)]))
`;
  return JSON.parse(
    execFileSync("python3", ["-IB", "-c", parser], {
      input: JSON.stringify(sources),
      encoding: "utf8",
    }),
  );
}

export function moduleImports(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) throw Error("无法解析 " + file);
  const deps = new Set();
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) deps.add(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText(source);
      let arg = node.arguments[0];
      if (
        call === "import" &&
        arg &&
        ts.isCallExpression(arg) &&
        arg.expression.getText(source).endsWith(".resolve")
      ) {
        arg = arg.arguments[0];
      }
      if (
        ["import", "require", "require.resolve"].includes(call) &&
        arg &&
        ts.isStringLiteralLike(arg)
      )
        deps.add(arg.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return sorted(deps);
}

const purposes = {
  "index.json":
    "组合世界、锚点、模型、几何、材质、行为与分组，指定版本和历史记录摘要",
  "package.json": "声明开发、类型检查、建造、验收及截图命令和工具版本",
  "metaverse.json": "选择空间、授权地块和 SDK 建造入口",
  "main.ts": "编译外景并按作者编辑意图规划操作，提供历史清单对照入口",
  "legacy-catalog.ts":
    "复原历史外景清单供差异比对，禁止作为已发布物件的删除依据",
  "exterior.ts": "读取并校验外景编辑约束和适用实体",
  "edit.ts": "分别规划办公室和外景改动，保持未改几何的历史坐标",
  "office.ts": "在物理区执行办公室描述的增量编辑",
  "waterfront.ts": "按米制描述生成步道铺装、石段、扶手及材质",
  "placement.ts": "把测绘模型与边界变换到场景坐标",
  "riverValleyRelief.ts": "核对河谷地形来源并合并高程网格和署名",
  "changes.ts": "按原值与目标值检测冲突，生成实体正向和反向操作",
  "compile.ts": "展开版本化配方的实例、几何和材质",
  "recovery.mjs": "保存变更归档，验证当前值后恢复原记录",
  "edit-package.mjs": "对照两份作者目录，按权限和 SDK 操作计算完整场景增量",
  "import-scene.mjs": "从选定的已发布版本提取独立作者目录和历史摘要",
  "scene.mjs": "独立编译作者目录，校验模型、模板、巡演与锚点引用",
  "scene.d.mts": "声明独立场景编译器的类型契约",
  "cache-office-assets.mjs": "通过 SDK 填充历史办公室缓存，可能使用已授权凭据",
  "explore-onemap.mjs": "通过 Playwright 观察 OneMap 页面和三维地图请求",
  "bake-ground-skylight.mjs": "在本地查看器按采样方向烘焙地面天光遮挡",
  "bake-distant-districts.mjs":
    "从带高度的地图源和简化后的多边形生成远区天际线矢量瓦片",
  "bake-fullerton-sign.mjs": "将滨水入口字标配准到门廊顶棚",
  "simplify-skypark-tree.mjs":
    "在保留纹理接缝和树干转折的前提下简化空中花园树木",
  "upload-models.mjs": "上传外景模型和贴图并可生成扩展草稿，包含线上写操作",
  "check-office-overview.mjs": "在查看器核验缓存、完整楼体和办公室标记",
  "check-system-preview.mjs": "用草稿预览检查室内、扩展层和资源加载",
  "align-office.py": "调用通用重建工具配准办公室和宿主楼体",
  "convert-onemap.py": "调用通用重建工具转换 OneMap 测绘分片",
  "download-onemap.py": "调用通用重建工具下载 OneMap 测绘分片",
  "prepare-ground.py": "调用通用重建工具生成配准地面",
};

function policy(path, text) {
  const file = basename(path);
  if (/^(check-|verify-|test_)|\.test\./.test(file))
    return ["审计", "保留原验收入口，静态包不执行测试", "独立测试或预览环境"];
  if (file === "upload-models.mjs")
    return [
      "发布",
      "隔离有写入权限的历史流程，离线禁止调用",
      "portable.mjs export",
    ];
  if (file === "cache-office-assets.mjs")
    return ["缓存", "离线恢复替代需要凭据的旧下载入口", "portable.mjs restore"];
  if (/^(download|explore)-/.test(file))
    return [
      "采集",
      "保留供应方采集方法，离线读取已发布结果",
      "models.json 和已验证 GLB",
    ];
  if (file === "legacy-catalog.ts")
    return [
      "历史对照",
      "仅保留作差异定位，旧列表会遗漏线上实体",
      "authoring/index.json",
    ];
  if (!path.startsWith(scripts + "/"))
    return [
      "构建入口",
      "保留构建或编辑契约，离线仅消费编译结果",
      path.includes("tide-arena")
        ? "defaults.v1.json 与作者分组"
        : "authoring/index.json",
    ];
  if (/^(align-|convert-|prepare-)/.test(file))
    return [
      "配准转换",
      "保留通用重建接口和旧命令兼容性",
      "world.json 与实体 pose",
    ];
  if (/^(scene_config|context_geometry)/.test(file))
    return [
      "参数",
      "保留导入场景参数的共享读取或变换逻辑",
      "world.json 与实体 pose",
    ];
  if (
    /sky|cloud|marine-air|anchorage-water|reservoir-(waves|shelter)|water-reflectance/.test(
      file,
    ) &&
    !/skypark|skyline/.test(file)
  )
    return [
      "环境",
      "保留采样方法和标定依据，离线沿用原环境参数与纹理",
      "programs.json 与环境纹理",
    ];
  if (
    /daylight|light|finish|glaz|reflect|occlusion|exposure|cladding|atlas|surface|tint|facade|material|texture|bark|glass|grain|tiles|slate/.test(
      file,
    )
  )
    return [
      "材质",
      "保留采样与表面校准，沿用 GLB 内嵌材质和独立贴图",
      "materials.json 与哈希资源",
    ];
  if (/^bake-|^simplify-|__main__/.test(file + text.slice(-300)))
    return [
      "离线生成",
      "保留测绘或烘焙方法，运行时直接读取产物",
      "models.json、geometry.json 与哈希资源",
    ];
  return [
    "共享模块",
    "保留离线脚本调用的几何或数据处理方法",
    "已编译实体与哈希资源",
  ];
}

function sourcePaths(text) {
  const paths =
    text.match(
      /(?:references|build|scripts|assets)\/[\w./-]+\.(?:json|geojson|py|mjs|gltf?|glb|webp|png|jpe?g|tif|xml|osm|csv|npz)\b/g,
    ) ?? [];
  for (const m of text.matchAll(
    /['"](references|build|scripts)['"]\s*\/\s*['"]([\w.-]+)['"]/g,
  ))
    paths.push(m[1] + "/" + m[2]);
  return sorted(paths);
}

function publicUrls(text) {
  return sorted(
    (text.match(/https?:\/\/[^\s"'<>\x60]+/g) ?? [])
      .map((url) => url.replace(/[。，.;]+$/, ""))
      .filter((url) => {
        if (!URL.canParse(url)) return false;
        const { hostname, username, password } = new URL(url);
        return (
          !username &&
          !password &&
          !/^(?:localhost|127\.|\[::1\])/.test(hostname) &&
          !/[?&](?:token|key|sig|signature|auth)=/i.test(url)
        );
      }),
  );
}

function runtimeSources(external, snapshot) {
  return external.map((item) => {
    const props = snapshot.entities.find((x) => x.id === item.id).body.props;
    const sources =
      item.kind === "map"
        ? props.environment.map.sources
        : props.externalContent?.sources;
    const source = sources?.[item.index];
    const domain = item.url ? new URL(item.url).hostname : "space-api";
    const revision =
      domain === "raw.githubusercontent.com"
        ? new URL(item.url).pathname.split("/")[3]
        : undefined;
    const boundary = revision
      ? /^[a-f0-9]{40}$/.test(revision)
        ? "固定提交，仍需联网"
        : "可变分支，仍需联网"
      : {
          map: "地图服务，瓦片和服务可用性未冻结",
          content: "流式索引和子资源未冻结",
          liveScreen: "空间 API 提供播放地址，作者目录仅保留引用",
          link: "空间 API 提供跳转地址，作者目录仅保留引用",
        }[item.kind];
    return {
      ...item,
      domain,
      boundary,
      attribution: source?.attribution,
      license: source?.license,
      resourcePrefixes: source?.resourcePrefixes,
    };
  });
}

function sourceRows(snapshot, groups) {
  const { wanted, externalContent, sourceOnly } = collectReferences(snapshot);
  const byId = new Map(snapshot.entities.map(({ id, body }) => [id, body]));
  const models = JSON.parse(read(authoring + "/models.json"));
  const names = new Map(
    Object.entries(models).map(([key, hash]) => [hash, key]),
  );
  const assets = wanted.map(({ hash, kind, references }) => {
    const owners = sorted(
      references
        .filter((ref) => ref.includes(":"))
        .map((ref) => ref.split(":")[0]),
    );
    const sources = owners.flatMap((id) => {
      const props = byId.get(id).props ?? {};
      const keys = Object.keys(props).filter((key) =>
        /source|credit|manufacturer|来源|署名|影像|参考|原始分片|版权|测绘模型|素材|许可|参照/i.test(
          key,
        ),
      );
      return keys.length
        ? [{ id, group: groups.get(id), fields: keys.sort() }]
        : [];
    });
    return { hash, kind, references, model: names.get(hash), sources };
  });
  return {
    assets,
    sourceOnly,
    dynamicDependencies: runtimeSources(externalContent, snapshot),
  };
}

function sourceCatalog() {
  const tracked = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      "scenes/marina-bay/references",
      "scenes/marina-bay/build",
      "scenes/marina-bay/context.json",
    ],
    { cwd: root, encoding: "utf8" },
  );
  const files = tracked
    .split("\0")
    .filter((path) => /\.(?:json|geojson|md)$/.test(path));
  const index = JSON.parse(read(indexPath));
  for (const group of [...index.groups, index.programs, index.world])
    files.push(authoring + "/" + group);
  return files
    .sort()
    .map((path) => ({ path, urls: publicUrls(read(path)) }))
    .filter((item) => item.urls.length);
}

function entryPurpose(path, text, parsed) {
  const name = basename(path);
  if (purposes[name]) return purposes[name];
  if (parsed?.purpose) return parsed.purpose;
  const tests = [...text.matchAll(/\b(?:it|test)\(\s*['"]([^'"\n]+)['"]/g)].map(
    (x) => x[1],
  );
  if (tests.length) return "验证" + tests.slice(0, 2).join("、");
  const doc = text.match(/\/\*\*\s*([^\n*]+)/)?.[1]?.trim();
  if (doc) return doc;
  throw Error("请补充入口用途 " + path);
}

export function buildInventory() {
  const scriptFiles = files(scripts);
  if (scriptFiles.length !== 211)
    throw Error("脚本范围变化，请重新审计 " + scriptFiles.length);
  const entries = [
    ...files("scenes/marina-bay/build"),
    ...files("scenes/recipes"),
    ...files("scenes/tide-arena"),
    indexPath,
    "scenes/marina-bay/metaverse.json",
    "scenes/marina-bay/package.json",
  ].sort();
  const scene = compileScene(join(root, indexPath));
  const index = JSON.parse(read(indexPath));
  const groups = new Map(
    index.groups.flatMap((file) =>
      Object.keys(JSON.parse(read(authoring + "/" + file))).map((id) => [
        id,
        file,
      ]),
    ),
  );
  const { assets, sourceOnly, dynamicDependencies } = sourceRows(scene, groups);
  if (
    scene.spaceId !== pin.spaceId ||
    scene.seq !== pin.seq ||
    assets.length !== 638
  )
    throw Error("第 349 版资源引用范围已改变");
  const texts = new Map(
    [...scriptFiles, ...entries].map((path) => [path, read(path)]),
  );
  const py = [...texts.keys()].filter((path) => path.endsWith(".py"));
  const parsed = pythonModules(py.map((path) => texts.get(path)));
  const modules = new Map(py.map((path, i) => [path, parsed[i]]));
  const entityIds = new Set(groups.keys());
  const items = [...texts].map(([path, text]) => {
    const info = modules.get(path);
    const [category, reason, replacement] = policy(path, text);
    let dependencies = info?.deps ?? [];
    if (path === indexPath) {
      dependencies = [
        ...index.groups,
        index.geometry,
        index.materials,
        index.anchors,
        index.world,
        index.models,
        index.programs,
      ].sort();
    } else if (path.endsWith("package.json")) {
      const pkg = JSON.parse(text);
      dependencies = sorted(Object.keys(pkg.devDependencies ?? {}));
    } else if (path.endsWith("metaverse.json")) {
      dependencies = [JSON.parse(text).buildScript];
    } else if (!info) dependencies = moduleImports(path, text);
    // 显式引用既可能是历史输入，也可能是当前产物。
    if (path.endsWith("/bake-ground-skylight.mjs"))
      dependencies = ["THREE", "renderer", "scene"];
    const requirements = [
      ...text.matchAll(/^#\s*dependencies\s*=\s*(\[.*\])$/gm),
    ].flatMap((m) => JSON.parse(m[1]));
    const ids = sorted(
      (text.match(/[a-zA-Z][a-zA-Z0-9_.-]+/g) ?? []).filter((id) =>
        entityIds.has(id),
      ),
    );
    const hashes = sorted(text.match(/[0-9a-f]{64}/g) ?? []);
    const paths = sourcePaths(text);
    const commands = path.endsWith("package.json")
      ? Object.keys(JSON.parse(text).scripts ?? {}).sort()
      : [];
    return {
      path,
      sha256: sha(text),
      category,
      purpose: entryPurpose(path, text, info),
      disposition: category === "发布" ? "隔离" : "保留",
      reason,
      replacement,
      dependencies,
      commands,
      requirements,
      sourcePaths: paths,
      sourceUrls: publicUrls(text),
      entityIds: ids,
      hashes,
    };
  });
  const scope = {
    scriptCount: scriptFiles.length,
    entryCount: entries.length,
    totalFiles: items.length,
  };
  return {
    version: 1,
    scope,
    spaceId: scene.spaceId,
    seq: scene.seq,
    items,
    dynamicDependencies,
    assets,
    sourceOnly,
    candidate: {
      index: indexPath,
      compiler: "scenes/recipes/scene.mjs",
      sha256: sha(JSON.stringify(scene)),
      entityCount: scene.entities.length,
    },
    sourceCatalog: sourceCatalog(),
  };
}

function markdown({ scope, items, dynamicDependencies, assets, sourceOnly }) {
  const safe = (s) =>
    s.replaceAll("|", "&#124;").replaceAll("<", "&lt;").replaceAll("\n", " ");
  return [
    "# 第 349 版来源盘点",
    "",
    "由 inventory.mjs 生成。" +
      scope.scriptCount +
      " 个场景脚本和 " +
      scope.entryCount +
      " 个作者、构建与测试入口。用法见 [交付说明](portable.md)。",
    "模块用途优先沿用作者说明。路径、实体和哈希表示源码中的显式引用，不能据此证明某模型由该脚本最后写入。完整依赖、模型来源字段和引用见 [机器清单](inventory.json)。",
    "",
    "## 联网边界",
    "",
    "离线数据包含 " +
      assets.length +
      " 个哈希资源。" +
      sourceOnly.length +
      " 条属性中的来源记录仅保留出处。地图、外部瓦片、直播和跳转内容均未打包，署名及许可网址另存于原实体。",
    "",
    "| 实体 | 类型 | 供应方 | 复现条件 |",
    "|---|---|---|---|",
    ...dynamicDependencies.map(
      (x) => `| ${x.id} | ${x.kind} | ${x.domain} | ${x.boundary} |`,
    ),
    "",
    "## 文件表",
    "",
    "| 文件 | 用途 | 模块和数据依赖 | 分类和决定 | 理由 | 替代数据或入口 |",
    "|---|---|---|---|---|---|",
    ...items.map((x) => {
      const deps = [
        ...x.dependencies,
        ...x.requirements,
        ...x.commands.map((command) => "script:" + command),
        ...x.sourcePaths,
      ];
      const description = deps.length
        ? deps.map(safe).join("、")
        : "由调用方提供场景和渲染器";
      return `| [${basename(x.path)}](${x.path.replace("scenes/", "../")}) | ${safe(x.purpose)} | ${description} | ${x.category} · ${x.disposition} | ${x.reason} | ${x.replacement} |`;
    }),
    "",
  ].join("\n");
}

export function inventoryOutputs(data) {
  return {
    "inventory.json": JSON.stringify(data, null, 2) + "\n",
    "inventory.md": markdown(data),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { check: { type: "boolean" } } });
  const data = buildInventory();
  for (const [name, text] of Object.entries(inventoryOutputs(data))) {
    const path = join(import.meta.dirname, name);
    if (!values.check) writeFileSync(path, text);
    else if (readFileSync(path, "utf8") !== text)
      throw Error(name + " 过期，请运行 node scenes/verify/inventory.mjs");
  }
  console.log({
    ...data.scope,
    assets: data.assets.length,
    external: data.dynamicDependencies.length,
    models: data.assets.filter((x) => x.kind === "model").length,
    sourceOnly: data.sourceOnly.length,
  });
}
