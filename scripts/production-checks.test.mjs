import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { classify, endpoints, request, retryAfterMs, runCheck, timeoutPhase } from './production-checks.mjs';
import { releaseInfo } from '../shared/releaseInfo.mts';
import { createVaultReadiness } from '../backend/src/vaultReadiness.ts';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const ORIGIN = 'https://private-share.cure.my.id';
const health = { status:'ok', cloudVaultEnabled:true, p2pSignaling:'ephemeral-memory-only' };
const config = { iceServers:[{urls:'stun:example.invalid'}], sessionTtlMs:900_000,
  maxCodeLength:6, cloudVault:{ enabled:true, supportsRetention:true, quotaBytes:500, retentionHours:24 } };
const json = (object, extra = {}) => ({
  curlExit:0, status:200, contentType:'application/json; charset=utf-8',
  body:JSON.stringify(object), releaseSha:SHA, allowOrigin:ORIGIN,
  timing:{dns:0.01,ttfb:0.2,total:0.25}, ...extra,
});
const failure = (status, extra = {}) => ({curlExit:0,status,body:'synthetic',...extra});
const stamp = (sha) => '<meta name="private-share-release" content="' + sha + '">';
const html = (body, sha = SHA) => ({
  curlExit:0,status:200,contentType:'text/html',body:stamp(sha)+body,
});
const fake = (results, extra = {}) => {
  let time = 0; const waits = []; const reports = []; const calls = [];
  return {
    waits,reports,calls,
    options:{
      probe:async(url,timeout,options)=>{
        calls.push({url,timeout,options});
        const result=results.shift();
        if (!result) throw new Error('fixture exhausted');
        time+=result.cost ?? 10;
        return result;
      },
      now:()=>time,wait:async(ms)=>{waits.push(ms);time+=ms;},
      random:()=>0,report:r=>reports.push(r),...extra,
    },
  };
};

test('seven distinct HTTPS endpoints and expected browser origin for each API',()=>{
  assert.equal(Object.keys(endpoints).length,7);
  assert.equal(new Set(Object.values(endpoints).map(s=>s.url)).size,7);
  for (const [name,spec] of Object.entries(endpoints)) {
    assert.equal(new URL(spec.url).protocol,'https:');
    assert.equal(spec.origin,name.startsWith('backend-')?ORIGIN:undefined);
  }
  assert.equal(endpoints['backend-health'].timeoutMs,90_000);
  assert.equal(endpoints['frontend-home'].timeoutMs,30_000);
});

test('platform metadata normalizes full SHA and fails closed when absent/invalid',()=>{
  assert.deepEqual(releaseInfo(SHA.toUpperCase()),{releaseSha:SHA});
  for (const value of [undefined,'','short','f'.repeat(39),'x'.repeat(40),SHA+'\n']) {
    assert.deepEqual(releaseInfo(value),{releaseSha:null});
  }
});

test('frontend HTML requires marker, valid content type, and exactly one target SHA',()=>{
  const home=endpoints['frontend-home'],oauth=endpoints['frontend-oauth'];
  assert.equal(classify(home,html('<title>Private Share</title>'),SHA).ok,true);
  assert.equal(classify(oauth,html('<script>const name="ps-login"</script>'),SHA).ok,true);
  assert.equal(classify(oauth,html('<title>Private Share</title>'),SHA).reason,'html-contract');
  assert.equal(classify(home,json({marker:'Private Share'}),SHA).reason,'html-contract');
  assert.equal(classify(home,html('Private Share',OTHER),SHA).reason,'sha-mismatch');
  assert.equal(classify(oauth,html('ps-login',''),SHA).reason,'sha-unavailable');
  assert.equal(classify(home,html(stamp(OTHER)+'Private Share'),SHA).reason,'sha-unavailable');
});

test('health requires target release, signaling, Vault capability and valid CORS',()=>{
  const s=endpoints['backend-health'];
  assert.equal(classify(s,json(health),SHA).ok,true);
  assert.equal(classify(s,json({...health,cloudVaultEnabled:false}),SHA).reason,'health-contract');
  assert.equal(classify(s,json({...health,p2pSignaling:'wrong'}),SHA).reason,'health-contract');
  assert.equal(classify(s,json(health,{releaseSha:OTHER}),SHA).reason,'sha-mismatch');
  assert.equal(classify(s,json(health,{releaseSha:''}),SHA).reason,'sha-unavailable');
  assert.equal(classify(s,json(health,{allowOrigin:'https://other.invalid'}),SHA).reason,'cors-contract');
  assert.equal(classify(s,json(health,{allowOrigin:''}),SHA).reason,'cors-contract');
  assert.equal(classify(s,json(health,{allowOrigin:'*'}),SHA).ok,true);
  assert.equal(classify(s,json(health,{allowOrigin:ORIGIN+', *'}),SHA).reason,'cors-contract');
});

test('config validates actual shared contract, ICE URLs/credentials and positive TTL/quota',()=>{
  const s=endpoints['backend-config'];
  assert.equal(classify(s,json(config),SHA).ok,true);
  for (const iceServers of [[],[{}],[null],[{urls:[]}],[{urls:'https://bad.invalid'}],
    [{urls:'stun:'}],[{urls:'stun:example.invalid:99999'}],
    [{urls:'turn:example.invalid',username:'synthetic'}],[{urls:'turns:example.invalid',credential:'synthetic'}]]) {
    assert.equal(classify(s,json({...config,iceServers}),SHA).reason,'config-contract');
  }
  assert.equal(classify(s,json({...config,iceServers:[
    {urls:['stun:example.invalid:3478','stun:[::1]:3478']},
    {urls:'turns:example.invalid:5349?transport=tcp',username:'synthetic-user',credential:'synthetic-credential'},
  ]}),SHA).ok,true);
  for (const patch of [{sessionTtlMs:undefined},{sessionTtlMs:-1},{sessionTtlMs:1.5},
    {maxCodeLength:undefined},{maxCodeLength:4}]) {
    assert.equal(classify(s,json({...config,...patch}),SHA).reason,'config-contract');
  }
  for (const patch of [{enabled:false},{supportsRetention:false},{quotaBytes:0},{quotaBytes:1.5},{retentionHours:0}]) {
    assert.equal(classify(s,json({...config,cloudVault:{...config.cloudVault,...patch}}),SHA).reason,'config-contract');
  }
  assert.equal(classify(s,json({...config,cloudVault:{...config.cloudVault,retentionHours:0.25}}),SHA).ok,true);
  assert.equal(classify(s,{...json({}),contentType:'text/html'},SHA).reason,'json-content-type');
  assert.equal(classify(s,{...json({}),body:'{'},SHA).reason,'invalid-json');
  assert.equal(classify(s,json([]),SHA).reason,'json-contract');
});

test('version checks reject old, missing, malformed or reflected query SHA and backend header mismatch',()=>{
  for (const name of ['frontend-version','backend-version']) {
    const s=endpoints[name];
    assert.equal(classify(s,json({releaseSha:SHA}),SHA).ok,true);
    assert.equal(classify(s,json({releaseSha:OTHER}),SHA).reason,'sha-mismatch');
    assert.equal(classify(s,json({releaseSha:SHA.slice(0,7)}),SHA).reason,'sha-unavailable');
    assert.equal(classify(s,json({release:SHA}),SHA).reason,'sha-unavailable');
    assert.equal(classify(s,json({releaseSha:null}),SHA).reason,'sha-unavailable');
  }
  assert.equal(classify(endpoints['backend-version'],json({releaseSha:SHA},{releaseSha:OTHER}),SHA).reason,'sha-mismatch');
});

test('mixed-release regression: responding health/config/HTML from old deployment cannot pass with new version',()=>{
  const fixtures=[
    ['frontend-home',html('Private Share',OTHER)],
    ['frontend-oauth',html('ps-login',OTHER)],
    ['backend-health',json(health,{releaseSha:OTHER})],
    ['backend-config',json(config,{releaseSha:OTHER})],
    ['frontend-version',json({releaseSha:SHA})],
    ['backend-version',json({releaseSha:SHA})],
  ];
  const results=fixtures.map(([name,result])=>classify(endpoints[name],result,SHA));
  assert.deepEqual(results.map(r=>r.ok),[false,false,false,false,true,true]);
  assert.equal(results.every(r=>r.ok),false);
});

test('readiness distinguishes dependency failure from gateway and requires target SHA/CORS',()=>{
  const s=endpoints['backend-readiness'];
  assert.equal(classify(s,json({status:'ready',database:'ok',objectStorage:'ok'}),SHA).ok,true);
  for (const [database,objectStorage,reason] of [
    ['unavailable','ok','readiness-database'],['ok','unavailable','readiness-storage'],
    ['unavailable','unavailable','readiness-database-and-storage'],
  ]) {
    assert.equal(classify(s,json({status:'not-ready',database,objectStorage},{status:503}),SHA).reason,reason);
  }
  assert.equal(classify(s,failure(503),SHA).reason,'gateway-unavailable');
  assert.equal(classify(s,json({status:'ready',database:'ok',objectStorage:'unavailable'}),SHA).reason,'readiness-contract');
  assert.equal(classify(s,json({status:'ready',database:'ok',objectStorage:'ok'},{releaseSha:OTHER}),SHA).reason,'sha-mismatch');
});

test('readiness dependency probes coalesce concurrent calls, cache failure and recover without exposing errors',async()=>{
  let time=0, db=0, storage=0, fail=true, initialized=false;
  const check=createVaultReadiness(()=>initialized?{
    database:async()=>{db++;if(fail)throw new Error('synthetic-secret-not-for-output');},
    objectStorage:async()=>{storage++;},
  }:null,{cacheMs:60_000,now:()=>time});
  assert.deepEqual(await check(),{status:'not-ready',database:'unavailable',objectStorage:'unavailable'});
  assert.equal(db,0);
  initialized=true;
  const results=await Promise.all([check(),check(),check()]);
  assert.equal(db,1);assert.equal(storage,1);
  assert.ok(results.every(r=>r.status==='not-ready'&&r.database==='unavailable'&&r.objectStorage==='ok'));
  assert.equal(JSON.stringify(results).includes('synthetic-secret-not-for-output'),false);
  fail=false;time=59_999;
  assert.equal((await check()).status,'not-ready');assert.equal(db,1);
  time=60_000;
  assert.deepEqual(await check(),{status:'ready',database:'ok',objectStorage:'ok'});
  assert.equal(db,2);assert.equal(storage,2);
});

test('classifies DNS, connect, TLS, timeout, rate-limit, gateway and HTTP failures',()=>{
  const s=endpoints['backend-health'];
  for (const [code,reason] of [[5,'dns'],[6,'dns'],[7,'connect'],[28,'timeout'],[35,'tls'],[60,'tls'],
    [63,'response-too-large'],[52,'transport'],[-1,'curl-unavailable']]) {
    assert.equal(classify(s,{curlExit:code,status:0,body:''},SHA).reason,reason);
  }
  for (const [status,reason] of [[429,'rate-limit'],[502,'gateway-unavailable'],[503,'gateway-unavailable'],
    [504,'gateway-unavailable'],[500,'http-server-error'],[302,'unexpected-redirect'],[401,'http-auth-or-protection'],
    [403,'http-auth-or-protection'],[404,'unexpected-http-status']]) {
    assert.equal(classify(s,failure(status),SHA).reason,reason);
  }
});

test('Retry-After supports seconds and HTTP dates; malformed values ignored',()=>{
  const now=Date.parse('2026-12-24T00:00:00Z');
  assert.equal(retryAfterMs('7',now),7000);
  assert.equal(retryAfterMs('Thu, 24 Dec 2026 00:00:10 GMT',now),10000);
  assert.equal(retryAfterMs('Wed, 23 Dec 2026 23:59:59 GMT',now),0);
  for (const bad of ['-1','1.5','not-a-date','']) assert.equal(retryAfterMs(bad,now),0);
});

test('transient failures retry with pacing, Retry-After, Origin and no raw secret output',async()=>{
  const f=fake([failure(429,{retryAfter:'15',body:'synthetic-secret-never-log'}),
    failure(502),{curlExit:28,status:0,body:''},json(health)]);
  const result=await runCheck(endpoints['backend-health'],SHA,f.options);
  assert.equal(result.ok,true);assert.equal(result.attempts,4);
  assert.deepEqual(f.waits,[15000,20000,30000]);
  assert.deepEqual(f.reports.map(r=>r.reason),['rate-limit','gateway-unavailable','timeout','ok']);
  assert.equal(JSON.stringify(f.reports).includes('synthetic-secret-never-log'),false);
  assert.equal(Object.hasOwn(result,'body'),false);
  assert.equal(Object.hasOwn(result,'releaseSha'),false);
  assert.equal(Object.hasOwn(result,'allowOrigin'),false);
  assert.equal(new URL(f.calls[0].url).searchParams.get('release'),SHA);
  assert.equal(f.calls[0].timeout,90_000);
  assert.equal(f.calls[0].options.origin,ORIGIN);
});

test('regression: deployment ready after 75s recovers instead of failing at 30s',async()=>{
  let time=0;const starts=[];
  const result=await runCheck(endpoints['backend-version'],SHA,{
    now:()=>time,wait:async(ms)=>{time+=ms;},random:()=>0,
    probe:async()=>{
      starts.push(time);time+=100;
      const served=time>=75_000?SHA:OTHER;
      return json({releaseSha:served},{releaseSha:served});
    },
  });
  assert.equal(result.ok,true);assert.ok(result.elapsedMs>=75_000&&result.elapsedMs<540_000);
  assert.ok(starts.length>=4);
});

test('persistent quick errors use the deadline rather than five attempts',async()=>{
  let time=0,calls=0;
  const result=await runCheck(endpoints['backend-health'],SHA,{
    now:()=>time,wait:async(ms)=>{time+=ms;},random:()=>0,
    probe:async()=>{calls++;time+=100;return failure(502);},
  });
  assert.equal(result.ok,false);assert.ok(calls>5);
  assert.ok(result.elapsedMs>=500_000&&result.elapsedMs<540_000);
  assert.equal(result.stopReason,'retry-budget');
});

test('deadline clamps request timeout and refuses excessive Retry-After; late success fails',async()=>{
  const f=fake([failure(429,{retryAfter:'600'})],{budgetMs:1000});
  const result=await runCheck(endpoints['backend-health'],SHA,f.options);
  assert.equal(result.ok,false);assert.equal(result.attempts,1);assert.equal(f.calls[0].timeout,1000);
  assert.deepEqual(f.waits,[]);assert.equal(result.stopReason,'retry-budget');
  const late=fake([{...json(health),cost:1001}],{budgetMs:1000});
  assert.equal((await runCheck(endpoints['backend-health'],SHA,late.options)).reason,'deadline-exceeded');
});

test('invalid TLS or protected endpoint ends without retry; final version snapshot never retries mismatch',async()=>{
  for (const sample of [{curlExit:60,status:0,body:''},failure(403)]) {
    const f=fake([sample]);
    assert.equal((await runCheck(endpoints['backend-health'],SHA,f.options)).attempts,1);
    assert.deepEqual(f.waits,[]);
  }
  const f=fake([json({releaseSha:OTHER})],{maxAttempts:1,budgetMs:100_000});
  assert.equal((await runCheck(endpoints['frontend-version'],SHA,f.options)).ok,false);
  assert.deepEqual(f.waits,[]);
});

test('one failed endpoint does not stop the other independent probes',async()=>{
  const a=fake([failure(403)]),b=fake([json({releaseSha:SHA})]);
  const results=await Promise.all([runCheck(endpoints['frontend-home'],SHA,a.options),
    runCheck(endpoints['backend-version'],SHA,b.options)]);
  assert.deepEqual(results.map(r=>r.ok),[false,true]);assert.equal(a.calls.length,1);assert.equal(b.calls.length,1);
});

test('timeout phases are hints; exceptions stay redacted',async()=>{
  assert.equal(timeoutPhase({ttfb:1}),'response-body');
  assert.equal(timeoutPhase({tls:1}),'response-headers');
  assert.equal(timeoutPhase({connect:1}),'tls-or-response');
  assert.equal(timeoutPhase({dns:1}),'connection');
  assert.equal(timeoutPhase({}),'dns-or-connection-or-unknown');
  const f=fake([],{probe:async()=>{throw new Error('not-for-logs');}});
  const result=await runCheck(endpoints['backend-health'],SHA,f.options);
  assert.equal(result.reason,'probe-internal');assert.equal(result.attempts,1);
  assert.equal(JSON.stringify(f.reports).includes('not-for-logs'),false);
});

test('curl loopback checks real Origin, SHA/ACAO headers, duplicates, redirects and timeout',async(t)=>{
  const server=http.createServer((req,res)=>{
    if(req.url==='/slow')return;
    if(req.url==='/limited'){res.writeHead(429,{'Retry-After':'3','Content-Type':'text/plain'});return res.end('synthetic');}
    if(req.url==='/redirect'){res.writeHead(302,{Location:'/ok'});return res.end();}
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','X-Private-Share-Release':SHA,
      'Access-Control-Allow-Origin':req.url==='/duplicate'?[ORIGIN,ORIGIN]:req.headers.origin||'https://wrong.invalid'});
    res.end(JSON.stringify({releaseSha:SHA}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const opt={allowLocalHttp:true,origin:ORIGIN};
  await assert.rejects(request(origin+'/ok',1000),/HTTPS required/);
  const ok=await request(origin+'/ok',1000,opt);
  assert.equal(classify(endpoints['backend-version'],ok,SHA).ok,true);
  assert.ok(ok.timing.total>=0);
  assert.equal(ok.releaseSha,SHA);assert.equal(ok.allowOrigin,ORIGIN);
  const duplicate=await request(origin+'/duplicate',1000,opt);
  assert.equal(classify(endpoints['backend-version'],duplicate,SHA).reason,'cors-contract');
  const limited=await request(origin+'/limited',1000,opt);
  assert.equal(limited.status,429);assert.equal(limited.retryAfter,'3');
  assert.equal((await request(origin+'/redirect',1000,opt)).status,302);
  const slow=await request(origin+'/slow',150,opt);
  assert.equal(slow.curlExit,28);assert.equal(slow.body,'');
});
