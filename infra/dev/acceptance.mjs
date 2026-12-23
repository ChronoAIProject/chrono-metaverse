#!/usr/bin/env node
// node infra/dev/acceptance.mjs http://127.0.0.1:8080
// 对已就绪的独立 API 做只读验收。固定负载测本机 HTTP 读取，不代表数据库或线上吞吐。
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

const [origin] = process.argv.slice(2);
const local = /^http:\/\/127\.0\.0\.1(?::([1-9]\d{0,4}))?\/?$/.exec(origin);
if (process.argv.length !== 3 || !local || Number(local[1]) > 65535) {
  console.error('用法：node infra/dev/acceptance.mjs http://127.0.0.1:8080');
  process.exit(2);
}

const timeoutMs = 5000;
const concurrency = 8;
const warmup = 16;
const samples = 200;
const app = '/api/app';
const me = '/api/v1/me';
const legacy = '/api/openapi.json';
const catalog = '/api/nyxid/openapi.json';
const guide = '/api/v1/agent-guide';
const space = '/api/v1/spaces/{space_id}';
const appFields = ['assistant', 'layout', 'name', 'permissionNamespace', 'theme'];
const security = [{ nyxid_identity: [] }];

async function get(path, status = 200) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(new URL(path, origin), { redirect: 'error', signal });
    const body = await response.text();
    assert(response.status === status, `预期 HTTP ${status}，收到 ${response.status}`);
    assert(response.headers.get('x-request-id'), '缺少 x-request-id');
    const type = status === 200 ? 'application/json' : 'application/problem+json';
    assert(response.headers.get('content-type')?.split(';')[0] === type, `应返回 ${type}`);
    if (path === app || status !== 200) {
      assert(response.headers.get('cache-control') === 'no-store', '缺少 no-store');
    }
    return JSON.parse(body);
  } catch (error) {
    // 失败报告不回显响应体或 JSON 解析器截取的内容。
    if (signal.aborted) throw new Error(`${path} 超时（${timeoutMs} ms）`);
    const reason = error instanceof SyntaxError ? '无效 JSON' : error.cause?.code ?? error.message;
    throw new Error(`${path} ${reason}`);
  }
}

async function checkApp() {
  const config = await get(app);
  assert(isDeepStrictEqual(Object.keys(config).sort(), appFields), '公开配置字段不符');
  assert(typeof config.name === 'string' && config.name && config.name.trim() === config.name &&
    !/\p{Cc}/u.test(config.name) && [...config.name].length <= 80,
    '应用名称无效');
  assert(config.permissionNamespace === 'metaverse', '权限命名空间不符');
  assert(config.layout === 'workspace' && config.theme === 'cma', '默认布局或主题不符');
  assert(typeof config.assistant === 'boolean', 'assistant 必须为布尔值');
}

async function checkAnonymous() {
  const problem = await get(me, 401);
  assert(problem.status === 401 && problem.code === 'unauthenticated', '匿名身份拒绝原因不符');
  assert(!('subject' in problem || 'serviceId' in problem), '匿名响应含身份字段');
}

async function readCatalog(path) {
  const doc = await get(path);
  assert(doc.openapi?.startsWith('3.') && doc.paths?.[space]?.get?.operationId === 'get_space',
    `${path} 缺少 OpenAPI 3 空间操作`);
  assert(doc.paths[guide]?.get?.operationId === 'get_agent_guide', `${path} 缺少代理指南`);
  const read = doc.paths[space].get;
  assert(isDeepStrictEqual(read.security, security) &&
    read.parameters?.some(p => p.in === 'path' && p.name === 'space_id'), `${path} 空间鉴权或参数不符`);
  const move = doc.paths[`${space}/rebuild/drafts/{draft_id}/moves`]?.post;
  assert(move?.operationId === 'move_rebuild_entities' && isDeepStrictEqual(move.security, security),
    `${path} 重建操作或鉴权不符`);
  const scheme = doc.components?.securitySchemes?.nyxid_identity;
  assert(scheme?.type === 'apiKey' && scheme.in === 'header' && scheme.name === 'X-NyxID-Identity-Token',
    `${path} 身份头声明不符`);
  return doc;
}

async function checkCatalogs() {
  const old = await readCatalog(legacy);
  const current = await readCatalog(catalog);
  const { [app]: config, [me]: identity, ...other } = current.paths;
  assert(isDeepStrictEqual(other, old.paths), '模板目录改变了原有操作');
  assert(config?.get?.operationId === 'getAppConfig' && !config.get.security?.length, '配置操作不符');
  assert(identity?.get?.operationId === 'getMyIdentity' &&
    isDeepStrictEqual(identity.get.security, security), '身份操作或鉴权声明不符');
  for (const item of [config, identity]) {
    assert(isDeepStrictEqual(Object.keys(item), ['get']), '模板操作仅允许 GET');
  }
  const schemas = current.components.schemas;
  assert(isDeepStrictEqual(Object.keys(schemas.AppConfig.properties).sort(), appFields), '配置 Schema 字段不符');
  assert(isDeepStrictEqual(Object.keys(schemas.Identity.properties).sort(),
    ['serviceId', 'subject']), '身份 Schema 字段不符');

  // 从通用目录推导完整的空间目录，检查固定编号、方法、剩余参数和鉴权声明。
  const spaceId = 'front-hall';
  const expected = { [guide]: old.paths[guide] };
  for (const [path, item] of Object.entries(other)) {
    assert(path === guide || /^\/api\/v1\/(spaces\/\{space_id\}|universes)(\/|$)/.test(path),
      '原目录包含非业务路径');
    if (!path.startsWith(space)) continue;
    for (const operation of [item, ...Object.values(item)]) {
      if (operation.parameters) {
        operation.parameters = operation.parameters.filter(p => p.name !== 'space_id');
      }
    }
    expected[path.replace('{space_id}', spaceId)] = item;
  }
  const scoped = await get(`${legacy}?spaceId=${spaceId}`);
  assert(isDeepStrictEqual(scoped.paths, expected), '原目录未按 spaceId 限定操作与参数');
  assert(isDeepStrictEqual(await get(`${catalog}?spaceId=${spaceId}`), scoped), '两份空间目录不一致');
  for (const path of [legacy, catalog]) {
    const problem = await get(`${path}?spaceId=ab`, 422);
    assert(problem.code === 'invalid_request', `${path} 应拒绝非法空间编号`);
  }
  console.log(`目录通过，原目录 ${Object.keys(old.paths).length} 条路径，模板新增 2 条，限定空间 ${Object.keys(expected).length} 条`);
}

async function benchmark(path, check) {
  const times = [];
  let errors = 0;
  let firstError;
  async function run(count, measure) {
    let next = 0;
    await Promise.all(Array.from({ length: concurrency }, async () => {
      while (next < count && !errors) {
        next++;
        const start = performance.now();
        try {
          await check();
          if (measure) times.push(performance.now() - start);
        } catch (error) {
          errors++;
          firstError ??= error;
        }
      }
    }));
    return next;
  }

  const warmed = await run(warmup, false);
  const attempted = await run(samples, true);
  times.sort((a, b) => a - b);
  const percentile = p => times.length ? times[Math.ceil(times.length * p) - 1].toFixed(2) : 'N/A';
  console.log(`GET ${path} 并发=${concurrency} 预热=${warmed} 样本=${attempted} 成功=${times.length} ` +
    `P50=${percentile(0.5)} ms P95=${percentile(0.95)} ms 错误=${errors}`);
  if (firstError) throw firstError;
}

try {
  assert(isDeepStrictEqual(await get('/api/healthz'), { status: 'ok' }), '健康状态不符');
  await checkApp();
  await checkAnonymous();
  console.log('就绪、公开配置和匿名 /api/v1/me 拒绝（401）通过');
  await checkCatalogs();
  console.log(`本机 HTTP 耗时含读完响应、解析 JSON 和基础断言，仅统计成功样本，单请求上限 ${timeoutMs} ms`);
  await benchmark(app, checkApp);
  await benchmark(me, checkAnonymous);
  for (const path of [legacy, catalog]) await benchmark(path, () => readCatalog(path));
} catch (error) {
  console.error(`验收失败，${error.message}`);
  process.exitCode = 1;
}
