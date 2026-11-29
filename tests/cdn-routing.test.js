import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import worker from '../src/index.js';

const rawDb = new DatabaseSync(':memory:');
for (const file of (await readdir(new URL('../migrations/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) {
  rawDb.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
}
const DB = {
  prepare(sql) {
    const statement = rawDb.prepare(sql);
    let params = [];
    return {
      bind(...values) { params = values; return this; },
      first(...values) { return statement.get(...(values.length ? values : params)) ?? null; },
      all(...values) { return { results: statement.all(...(values.length ? values : params)) }; },
      run(...values) {
        const result = statement.run(...(values.length ? values : params));
        return { meta: { changes: Number(result.changes) } };
      }
    };
  }
};

const objects = new Map();
const BUCKET = {
  async put(key, value, options = {}) {
    const body = Buffer.from(await value.arrayBuffer());
    objects.set(key, { body, type: options.httpMetadata?.contentType || 'application/octet-stream' });
    return { key, size: body.length };
  },
  async head(key) {
    const item = objects.get(key);
    return item ? { key, size: item.body.length } : null;
  },
  async get(key, options = {}) {
    const item = objects.get(key);
    if (!item) return null;
    const body = options.range ? item.body.subarray(options.range.offset, options.range.offset + options.range.length) : item.body;
    const etag = `"${key}-${item.body.length}"`;
    return {
      key, body, httpEtag: etag,
      writeHttpMetadata(headers) { headers.set('Content-Type', item.type); }
    };
  },
  async delete(key) { objects.delete(key); }
};
const makeCache = () => {
  const cache = new Map();
  return {
    async match(request) { return cache.get(request.url)?.clone(); },
    async put(request, response) { cache.set(request.url, response.clone()); },
    async delete(request) { return cache.delete(request.url); }
  };
};
const env = { DB, BUCKET, CACHE: makeCache(), ADMIN_TOKEN: 'cdn-test-admin', LOCAL: true, MAX_UPLOAD_MB: '25' };
const emptyObjects = new Map();
const emptyBucket = { ...BUCKET, async head(key) { const item = emptyObjects.get(key); return item ? { key, size: item.body.length } : null; }, async get(key, options = {}) { const item = emptyObjects.get(key); if (!item) return null; const body = options.range ? item.body.subarray(options.range.offset, options.range.offset + options.range.length) : item.body; return { key, body, httpEtag: `\"${key}-${item.body.length}\"`, writeHttpMetadata(headers) { headers.set('Content-Type', item.type); } }; } };
const emptyEnv = { ...env, BUCKET: emptyBucket };
const origins = new Map([
  ['edge-a.test', env],
  ['edge-b.test', env]
]);
const downHosts = new Set();
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname === '/api/node/health' && origins.has(url.hostname)) {
    if (downHosts.has(url.hostname)) return Response.json({ ok: false }, { status: 503 });
    return worker.fetch(new Request(url, init), origins.get(url.hostname), {});
  }
  return nativeFetch(input, init);
};

const call = (url, init = {}, runtime = env) => worker.fetch(new Request(url, init), runtime, {});
const admin = (path, method = 'GET', payload) => call(`https://origin.test${path}`, {
  method,
  headers: { 'X-Admin-Token': env.ADMIN_TOKEN, 'Content-Type': 'application/json' },
  ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
});

try {
  const unauthorized = await call('https://origin.test/api/admin/nodes');
  assert.equal(unauthorized.status, 401, 'admin node API rejects missing token');

  const self = await admin('/api/admin/nodes', 'POST', { name: '源站入口', baseUrl: 'https://origin.test', region: 'ORG', weight: 100, enabled: false });
  assert.equal(self.status, 201);
  const nodeA = await admin('/api/admin/nodes', 'POST', { name: 'Tokyo Edge', baseUrl: 'https://edge-a.test', region: 'TYO', weight: 3, enabled: true });
  const nodeB = await admin('/api/admin/nodes', 'POST', { name: 'Osaka Edge', baseUrl: 'https://edge-b.test', region: 'OSA', weight: 1, enabled: true });
  assert.equal(nodeA.status, 201);
  assert.equal(nodeB.status, 201);
  const duplicate = await admin('/api/admin/nodes', 'POST', { name: 'Duplicate', baseUrl: 'https://edge-a.test', region: 'TYO', weight: 1, enabled: true });
  assert.equal(duplicate.status, 400, 'duplicate origin rejected');
  const publicEnv = { ...env, LOCAL: false };
  const cloudAdmin = (path, payload) => worker.fetch(new Request(`https://origin.test${path}`, {
    method: 'POST', headers: { 'X-Admin-Token': env.ADMIN_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  }), publicEnv, {});
  assert.equal((await cloudAdmin('/api/admin/nodes', { name: 'HTTP Edge', baseUrl: 'http://edge.test', weight: 1 })).status, 400, 'public deployments require HTTPS nodes');
  assert.equal((await cloudAdmin('/api/admin/nodes', { name: 'Private Edge', baseUrl: 'https://127.0.0.1', weight: 1 })).status, 400, 'public deployments reject private IP nodes');

  const all = await admin('/api/admin/nodes');
  assert.equal((await all.json()).nodes.length, 3);
  const health = await call('https://origin.test/api/node/health');
  assert.equal(health.status, 200, 'node health endpoint reports a working DB and bucket');
  const healthData = await health.json();
  assert.equal(healthData.database, 'ok');
  assert.equal(healthData.storage, 'ok');
  await BUCKET.put('health/probe.txt', new Blob(['ok']));
  const objectHealth = await call('https://origin.test/api/node/health?key=health%2Fprobe.txt');
  assert.equal((await objectHealth.json()).objectAvailable, true, 'health probe confirms the requested object exists');
  const missingHealth = await call('https://origin.test/api/node/health?key=health%2Fmissing.txt');
  assert.equal((await missingHealth.json()).objectAvailable, false, 'health probe reports missing object');
  const nodeAId = (await nodeA.clone().json()).node.id;
  const nodeBId = (await nodeB.clone().json()).node.id;
  const edit = await admin(`/api/admin/nodes/${nodeAId}`, 'PATCH', { region: 'TYO-2' });
  assert.equal(edit.status, 200);

  // Weighted remote selection uses the configured 3:1 edge weights while the local origin is disabled.
  // Shared object storage is represented by BUCKET on both edge endpoints.
  const counts = { a: 0, b: 0 };
  for (let i = 0; i < 120; i++) {
    const key = `weighted/asset-${i}.bin`;
    await BUCKET.put(key, new Blob([`asset-${i}`]), { httpMetadata: { contentType: 'application/octet-stream' } });
    const response = await call(`https://origin.test/cdn/${key}`);
    assert.equal(response.status, 307, 'healthy remote node receives redirect');
    const target = new URL(response.headers.get('Location'));
    assert.equal(target.searchParams.get('__jigen_node'), '1', 'redirect has loop prevention marker');
    assert.notEqual(target.origin, 'https://origin.test', 'local origin is disabled in this weighted test');
    if (target.hostname === 'edge-a.test') counts.a++;
    else if (target.hostname === 'edge-b.test') counts.b++;
    else assert.fail(`unexpected node ${target.hostname}`);
  }
  const shareA = counts.a / (counts.a + counts.b);
  assert.ok(shareA > 0.65 && shareA < 0.85, `3:1 weighted routing should remain near the configured ratio: ${JSON.stringify(counts)}`);
  assert.ok(counts.a + counts.b === 120);
  const stickyKey = 'sticky/one-object.bin';
  await BUCKET.put(stickyKey, new Blob(['sticky']));
  const stickyFirst = await call(`https://origin.test/cdn/${stickyKey}`);
  const stickySecond = await call(`https://origin.test/cdn/${stickyKey}`);
  assert.equal(stickyFirst.headers.get('Location'), stickySecond.headers.get('Location'), 'same object remains on the same weighted node');

  await admin('/api/admin/nodes/' + (await self.clone().json()).node.id, 'PATCH', { enabled: true, weight: 1 });
  const localDistribution = { local: 0, remote: 0 };
  for (let i = 0; i < 120; i++) {
    const path = `local-weight/asset-${i}.bin`;
    await BUCKET.put(path, new Blob(['data']));
    const response = await call(`https://origin.test/cdn/${path}`);
    if (response.status === 200) localDistribution.local++;
    else if (response.status === 307) localDistribution.remote++;
    else assert.fail(`unexpected local weight response ${response.status}`);
  }
  assert.ok(localDistribution.local > 8 && localDistribution.local < 45, `local origin should receive its 1/5 share: ${JSON.stringify(localDistribution)}`);
  assert.equal(localDistribution.local + localDistribution.remote, 120);
  await admin('/api/admin/nodes/' + (await self.clone().json()).node.id, 'PATCH', { enabled: false });

  // Follow an edge redirect; the node must serve without redirecting again.
  const key = 'delivery/follow.txt';
  await BUCKET.put(key, new Blob(['edge response']), { httpMetadata: { contentType: 'text/plain' } });
  const first = await call(`https://origin.test/cdn/${key}`);
  const second = await call(first.headers.get('Location'));
  assert.equal(second.status, 200);
  assert.equal(await second.text(), 'edge response');
  assert.equal(second.headers.get('Access-Control-Allow-Origin'), '*');
  const cacheHit = await call(first.headers.get('Location'));
  assert.equal(cacheHit.status, 200);
  assert.equal(cacheHit.headers.get('X-CDN-Cache'), 'HIT', 'subsequent edge request is served from cache');
  const etag = cacheHit.headers.get('ETag');
  const notModified = await call(first.headers.get('Location'), { headers: { 'If-None-Match': etag } });
  assert.equal(notModified.status, 304, 'matching ETag returns 304');

  // If the weighted first choice is unavailable, the next healthy node receives the request.
  let failoverKey = '';
  for (let i = 0; i < 500; i++) {
    const candidate = `failover/object-${i}.txt`;
    const slot = Number.parseInt(createHash('sha256').update(candidate).digest('hex').slice(0, 8), 16) % 4;
    if (slot < 3) { failoverKey = candidate; break; }
  }
  assert.ok(failoverKey, 'create a path whose weighted first choice is edge-a');
  await BUCKET.put(failoverKey, new Blob(['failover']), { httpMetadata: { contentType: 'text/plain' } });
  downHosts.add('edge-a.test');
  const failover = await call(`https://origin.test/cdn/${failoverKey}`);
  assert.equal(failover.status, 307);
  assert.equal(new URL(failover.headers.get('Location')).hostname, 'edge-b.test', 'unhealthy first choice falls through to healthy edge-b');
  downHosts.delete('edge-a.test');

  // Per-object probe prevents redirecting to a node that lacks that object.
  const localOnly = 'origin-only/private-test.txt';
  await BUCKET.put(localOnly, new Blob(['origin fallback']), { httpMetadata: { contentType: 'text/plain' } });
  origins.set('edge-a.test', emptyEnv); origins.set('edge-b.test', emptyEnv);
  const missingOnEdge = await call(`https://origin.test/cdn/${localOnly}`);
  origins.set('edge-a.test', env); origins.set('edge-b.test', env);
  assert.equal(missingOnEdge.status, 200, 'missing edge object falls back to origin');
  assert.equal(await missingOnEdge.text(), 'origin fallback');

  // Offline nodes are skipped; if all edge nodes are unavailable, origin serves the object.
  downHosts.add('edge-a.test');
  downHosts.add('edge-b.test');
  const offlineKey = 'offline/fallback.txt';
  await BUCKET.put(offlineKey, new Blob(['fallback']), { httpMetadata: { contentType: 'text/plain' } });
  const offline = await call(`https://origin.test/cdn/${offlineKey}`);
  assert.equal(offline.status, 200);
  assert.equal(await offline.text(), 'fallback');
  downHosts.clear();

  // Range requests remain supported after node routing.
  const rangeKey = 'range/sample.txt';
  await BUCKET.put(rangeKey, new Blob(['0123456789']), { httpMetadata: { contentType: 'text/plain' } });
  const rangeRedirect = await call(`https://origin.test/cdn/${rangeKey}`);
  const rangeUrl = rangeRedirect.headers.get('Location');
  const range = await call(rangeUrl, { headers: { Range: 'bytes=2-5' } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), '2345');

  // Node CRUD endpoints are live, not mock UI-only actions.
  const deleteNode = await admin(`/api/admin/nodes/${nodeBId}`, 'DELETE');
  assert.equal(deleteNode.status, 200);
  const finalList = await admin('/api/admin/nodes');
  assert.equal((await finalList.json()).nodes.length, 2);

  console.log(JSON.stringify({
    ok: true,
    tests: ['admin-token-guard', 'node-create-list-update-delete', 'duplicate-node-rejection', 'public-https-node-validation', 'weighted-origin-and-edge-routing', 'weighted-redirect', 'stable-object-affinity', 'redirect-loop-guard', 'node-health-endpoint', 'object-availability-probe', 'edge-object-serving', 'edge-cache-hit', 'etag-304', 'unhealthy-node-failover', 'missing-object-origin-fallback', 'offline-node-origin-fallback', 'range-response'],
    distribution: counts
  }, null, 2));
} finally {
  globalThis.fetch = nativeFetch;
  rawDb.close();
}
