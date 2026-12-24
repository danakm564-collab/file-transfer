import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { classify, endpoints, request, retryAfterMs, runCheck, timeoutPhase } from './production-checks.mjs';
import { releaseInfo } from '../shared/releaseInfo.mts';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const json = (object) => ({
  curlExit: 0, status: 200, contentType: 'application/json; charset=utf-8',
  body: JSON.stringify(object), timing: { dns: 0.01, ttfb: 0.2, total: 0.25 },
});
const failure = (status, extra = {}) => ({ curlExit: 0, status, body: 'synthetic', ...extra });
const html = (body) => ({ curlExit: 0, status: 200, contentType: 'text/html', body });
const fake = (results, extra = {}) => {
  let time = 0; const waits = []; const reports = []; const calls = [];
  return {
    waits, reports, calls,
    options: {
      probe: async (url, timeout) => {
        calls.push({ url, timeout });
        const result = results.shift();
        if (!result) throw new Error('fixture exhausted');
        time += result.cost ?? 10;
        return result;
      },
      now: () => time,
      wait: async (ms) => { waits.push(ms); time += ms; },
      random: () => 0,
      report: (r) => reports.push(r), ...extra,
    },
  };
};

test('six distinct read-only endpoints, with larger backend timeout', () => {
  assert.equal(Object.keys(endpoints).length, 6);
  assert.equal(new Set(Object.values(endpoints).map(s => s.url)).size, 6);
  for (const spec of Object.values(endpoints)) assert.equal(new URL(spec.url).protocol, 'https:');
  assert.equal(endpoints['backend-health'].timeoutMs, 90_000);
  assert.equal(endpoints['frontend-home'].timeoutMs, 30_000);
});

test('platform release metadata normalizes full SHA and fails closed when absent or invalid', () => {
  assert.deepEqual(releaseInfo(SHA.toUpperCase()), { releaseSha: SHA });
  for (const value of [undefined, '', 'short', 'f'.repeat(39), 'x'.repeat(40), SHA+'\n']) {
    assert.deepEqual(releaseInfo(value), { releaseSha: null });
  }
});

test('home and OAuth have independent HTML markers and content type contracts', () => {
  const home = endpoints['frontend-home'], oauth = endpoints['frontend-oauth'];
  assert.equal(classify(home, html('<title>Private Share</title>'), SHA).ok, true);
  assert.equal(classify(oauth, html('<script>const name="ps-login"</script>'), SHA).ok, true);
  assert.equal(classify(oauth, html('<title>Private Share</title>'), SHA).reason, 'html-contract');
  assert.equal(classify(home, json({ marker: 'Private Share' }), SHA).reason, 'html-contract');
});

test('health and config require enabled Cloud Vault, valid JSON and positive retention quota', () => {
  const health = endpoints['backend-health'], config = endpoints['backend-config'];
  const valid = { iceServers: [{ urls: 'stun:example.invalid' }], cloudVault: {
    enabled: true, supportsRetention: true, quotaBytes: 500, retentionHours: 24,
  } };
  assert.equal(classify(health, json({ status:'ok', cloudVaultEnabled:true }), SHA).ok, true);
  assert.equal(classify(health, json({ status:'ok', cloudVaultEnabled:false }), SHA).reason, 'health-contract');
  assert.equal(classify(config, json(valid), SHA).ok, true);
  assert.equal(classify(config, json({ ...valid, cloudVault: { ...valid.cloudVault, enabled:false } }), SHA).reason, 'config-contract');
  assert.equal(classify(config, json({ ...valid, cloudVault: { ...valid.cloudVault, quotaBytes:0 } }), SHA).reason, 'config-contract');
  assert.equal(classify(config, json({ ...valid, iceServers: [] }), SHA).reason, 'config-contract');
  assert.equal(classify(config, html('old app'), SHA).reason, 'json-content-type');
  assert.equal(classify(config, { ...json({}), body: '{' }, SHA).reason, 'invalid-json');
  assert.equal(classify(config, json([]), SHA).reason, 'json-contract');
});

test('version checks reject old, abbreviated, missing, or reflected target query values', () => {
  for (const name of ['frontend-version', 'backend-version']) {
    assert.equal(classify(endpoints[name], json({ releaseSha: SHA }), SHA).ok, true);
    assert.equal(classify(endpoints[name], json({ releaseSha: OTHER }), SHA).reason, 'sha-mismatch');
    assert.equal(classify(endpoints[name], json({ releaseSha: SHA.slice(0,7) }), SHA).reason, 'sha-unavailable');
    assert.equal(classify(endpoints[name], json({ release: SHA }), SHA).reason, 'sha-unavailable');
    assert.equal(classify(endpoints[name], json({ releaseSha: null }), SHA).reason, 'sha-unavailable');
  }
});

test('classifies DNS, connect, TLS, timeout, rate-limit, gateway and HTTP failures', () => {
  const s = endpoints['backend-health'];
  for (const [code, reason] of [[5,'dns'],[6,'dns'],[7,'connect'],[28,'timeout'],[35,'tls'],[60,'tls'],[63,'response-too-large'],[52,'transport'],[-1,'curl-unavailable']]) {
    assert.equal(classify(s, { curlExit:code, status:0, body:'' }, SHA).reason, reason);
  }
  for (const [status, reason] of [[429,'rate-limit'],[502,'gateway-unavailable'],[503,'gateway-unavailable'],[504,'gateway-unavailable'],[500,'http-server-error'],[302,'unexpected-redirect'],[401,'http-auth-or-protection'],[403,'http-auth-or-protection'],[404,'unexpected-http-status']]) {
    assert.equal(classify(s, failure(status), SHA).reason, reason);
  }
});

test('Retry-After supports integer seconds and HTTP dates without accepting malformed values', () => {
  const now = Date.parse('2026-12-24T00:00:00Z');
  assert.equal(retryAfterMs('7', now), 7000);
  assert.equal(retryAfterMs('Thu, 24 Dec 2026 00:00:10 GMT', now), 10000);
  assert.equal(retryAfterMs('Wed, 23 Dec 2026 23:59:59 GMT', now), 0);
  for (const bad of ['-1', '1.5', 'not-a-date', '']) assert.equal(retryAfterMs(bad, now), 0);
});

test('transient failure retry honors Retry-After, exponential backoff, and redacts body', async () => {
  const f = fake([failure(429, { retryAfter:'7', body:'synthetic-secret-never-log' }),
    failure(502), { curlExit:28, status:0, body:'' }, json({ status:'ok', cloudVaultEnabled:true })]);
  const result = await runCheck(endpoints['backend-health'], SHA, f.options);
  assert.equal(result.ok, true);
  assert.equal(result.attempts, 4);
  assert.deepEqual(f.waits, [7000,4000,8000]);
  assert.deepEqual(f.reports.map(r=>r.reason), ['rate-limit','gateway-unavailable','timeout','ok']);
  assert.equal(JSON.stringify(f.reports).includes('synthetic-secret-never-log'), false);
  assert.equal(Object.hasOwn(result,'body'), false);
  assert.equal(new URL(f.calls[0].url).searchParams.get('release'), SHA);
  assert.equal(f.calls[0].timeout, 90_000);
});

test('invalid TLS or protected endpoint ends without retry', async () => {
  for (const sample of [{curlExit:60,status:0,body:''}, failure(403)]) {
    const f = fake([sample]);
    assert.equal((await runCheck(endpoints['backend-health'], SHA, f.options)).attempts, 1);
    assert.deepEqual(f.waits, []);
  }
});

test('budget clamps request timeout; excessive Retry-After prevents early retry', async () => {
  const f = fake([failure(429,{ retryAfter:'600' })], { budgetMs:1000 });
  const result = await runCheck(endpoints['backend-health'], SHA, f.options);
  assert.equal(result.ok,false);
  assert.equal(result.attempts,1);
  assert.equal(f.calls[0].timeout,1000);
  assert.deepEqual(f.waits,[]);
  assert.equal(result.stopReason,'retry-budget');
});

test('persistent errors stop at five attempts; stale version can recover', async () => {
  const f = fake(Array.from({length:5}, () => failure(502)));
  const result = await runCheck(endpoints['backend-health'], SHA, f.options);
  assert.equal(result.ok,false);
  assert.equal(result.attempts,5);
  assert.deepEqual(f.waits,[2000,4000,8000,16000]);
  const version = fake([json({ releaseSha:OTHER }), json({ releaseSha:SHA })]);
  assert.equal((await runCheck(endpoints['frontend-version'], SHA, version.options)).ok,true);
});

test('failure in one probe does not prevent other endpoint checks', async () => {
  const a = fake([failure(403)]), b = fake([json({releaseSha:SHA})]);
  const results = await Promise.all([
    runCheck(endpoints['frontend-home'], SHA, a.options),
    runCheck(endpoints['backend-version'], SHA, b.options),
  ]);
  assert.deepEqual(results.map(r=>r.ok), [false,true]);
  assert.equal(a.calls.length,1);
  assert.equal(b.calls.length,1);
});

test('timeout phases are diagnostic hints and unexpected probe exceptions stay redacted', async () => {
  assert.equal(timeoutPhase({ttfb:1}), 'response-body');
  assert.equal(timeoutPhase({tls:1}), 'response-headers');
  assert.equal(timeoutPhase({connect:1}), 'tls-or-response');
  assert.equal(timeoutPhase({dns:1}), 'connection');
  assert.equal(timeoutPhase({}), 'dns-or-connection-or-unknown');
  const f = fake([], { probe: async () => { throw new Error('not-for-logs'); } });
  const result = await runCheck(endpoints['backend-health'], SHA, f.options);
  assert.equal(result.reason,'probe-internal');
  assert.equal(result.attempts,1);
  assert.equal(JSON.stringify(f.reports).includes('not-for-logs'), false);
});

test('curl integration uses local synthetic HTTP only, reads metadata and diagnoses a timeout', async (t) => {
  const server = http.createServer((req,res) => {
    if (req.url === '/slow') return; // keep request open to force timeout
    if (req.url === '/limited') {
      res.writeHead(429, { 'Retry-After':'3','Content-Type':'text/plain' });
      return res.end('synthetic response');
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location:'/ok' }); return res.end();
    }
    res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8' });
    res.end(JSON.stringify({releaseSha:SHA}));
  });
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const opt = { allowLocalHttp:true };
  await assert.rejects(request(origin+'/ok', 1000), /HTTPS required/);
  const ok = await request(origin+'/ok', 1000, opt);
  assert.equal(classify(endpoints['backend-version'], ok, SHA).ok,true);
  assert.ok(ok.timing.total >= 0);
  const limited = await request(origin+'/limited', 1000, opt);
  assert.equal(limited.status,429);
  assert.equal(limited.retryAfter,'3');
  const redirect = await request(origin+'/redirect',1000,opt);
  assert.equal(redirect.status,302);
  const slow = await request(origin+'/slow',150,opt);
  assert.equal(slow.curlExit,28);
  assert.equal(slow.body,'');
});
