// Run only after npm run build with a synthetic Vercel SHA. All HTTP, SDK
// and backend runtime tests here use loopback, with no production credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { classify, endpoints, request } from './production-checks.mjs';
import { CloudflareR2Storage } from '../backend/dist/backend/src/r2Storage.js';

const SHA = process.env.GITHUB_SHA;
const ORIGIN = 'https://private-share.cure.my.id';
assert.match(SHA ?? '', /^[0-9a-f]{40}$/i, 'supply a synthetic full GITHUB_SHA for local build tests');

test('actual frontend build outputs embed the exact synthetic SHA in all three responses', async () => {
  for (const [name,path,type] of [
    ['frontend-home','index.html','text/html'],
    ['frontend-oauth','oauth.html','text/html'],
    ['frontend-version','release.json','application/json'],
  ]) {
    const body = await readFile('frontend/dist/'+path,'utf8');
    const verdict = classify(endpoints[name],{curlExit:0,status:200,contentType:type,body},SHA);
    assert.equal(verdict.ok,true,name+' '+verdict.reason);
  }
});

async function freePort() {
  const server=net.createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  await new Promise((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
  return port;
}

async function withBackend(sha, verify) {
  const port=await freePort();
  // Deliberately do not inherit any database, R2, OAuth, TURN or other
  // credentials from the runner. The application cannot migrate real data.
  const env={PATH:process.env.PATH,HOST:'127.0.0.1',PORT:String(port),NODE_ENV:'production',CORS_ORIGIN:ORIGIN};
  if (sha) env.RENDER_GIT_COMMIT=sha;
  const child=spawn(process.execPath,['backend/dist/backend/src/server.js'],{
    env,stdio:'ignore',
  });
  const exited=once(child,'exit').catch(()=>{});
  const base='http://127.0.0.1:'+port;
  try {
    let version;
    for(let i=0;i<60;i++){
      version=await request(base+'/api/version?release='+'b'.repeat(40),1000,{allowLocalHttp:true,origin:ORIGIN});
      if(version.status===200)break;
      if(child.exitCode!==null)throw new Error('synthetic backend exited');
      await delay(100);
    }
    assert.equal(version.status,200,'synthetic backend did not start');
    await verify(base,version);
  } finally {
    child.kill('SIGTERM');
    const killTimer=setTimeout(()=>child.kill('SIGKILL'),3000);
    await exited;
    clearTimeout(killTimer);
  }
}

test('compiled backend attaches release/CORS headers and reports unavailable dependencies without secrets', async () => {
  await withBackend(SHA,async(base,version)=>{
    assert.deepEqual(JSON.parse(version.body),{releaseSha:SHA.toLowerCase()});
    assert.equal(classify(endpoints['backend-version'],version,SHA).ok,true);
    const opt={allowLocalHttp:true,origin:ORIGIN};
    for(const path of ['/api/health','/api/config','/api/ready']){
      const response=await request(base+path,1000,opt);
      assert.equal(response.releaseSha,SHA.toLowerCase());
      assert.equal(response.allowOrigin,ORIGIN);
      const body=JSON.parse(response.body);
      if(path==='/api/ready') {
        assert.equal(response.status,503);
        assert.deepEqual(body,{status:'not-ready',database:'unavailable',objectStorage:'unavailable'});
        assert.equal(classify(endpoints['backend-readiness'],response,SHA).reason,'readiness-database-and-storage');
      } else {
        assert.equal(response.status,200);
      }
    }
    const denied=await request(base+'/api/version',1000,{allowLocalHttp:true,origin:'https://other.invalid'});
    assert.equal(classify(endpoints['backend-version'],denied,SHA).reason,'cors-contract');
  });
});

test('compiled backend with missing hosting metadata fails closed (even with target query SHA)', async () => {
  await withBackend(null,async(_base,version)=>{
    assert.deepEqual(JSON.parse(version.body),{releaseSha:null});
    assert.equal(classify(endpoints['backend-version'],version,SHA).reason,'sha-unavailable');
  });
});

test('R2 readiness uses a single HEAD bucket operation against a synthetic loopback S3 endpoint', async(t)=>{
  const seen=[];
  const server=http.createServer((req,res)=>{
    seen.push({method:req.method,url:req.url});
    res.writeHead(200);
    res.end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const storage=new CloudflareR2Storage({
    endpoint:'http://127.0.0.1:'+server.address().port,
    bucketName:'synthetic-bucket',accessKeyId:'synthetic-key',secretAccessKey:'synthetic-secret',
  });
  await storage.checkReadiness();
  assert.equal(seen.length,1);
  assert.equal(seen[0].method,'HEAD');
  assert.match(seen[0].url,/^\/synthetic-bucket(?:\/|\?|$)/);
});
