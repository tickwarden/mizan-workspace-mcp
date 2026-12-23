import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {startHttpServer} from '../src/http.js';

test('HTTP runtime resolves MIZAN_STATE_DIR at server startup, not module import',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-dynamic-state-')),root=path.join(tmp,'root'),state=path.join(tmp,'state');fs.mkdirSync(root);
 const old={state:process.env.MIZAN_STATE_DIR,password:process.env.MIZAN_ADMIN_PASSWORD,config:process.env.MIZAN_CONFIG};
 process.env.MIZAN_STATE_DIR=state;process.env.MIZAN_ADMIN_PASSWORD='test-only-password';delete process.env.MIZAN_CONFIG;
 const runtime=await startHttpServer(validatePolicy({profile:'balanced',roots:[root]}),{host:'127.0.0.1',port:0,admin:true,oauth:false});await once(runtime.server,'listening');
 t.after(async()=>{await runtime.close();fs.rmSync(tmp,{recursive:true,force:true});for(const[k,v]of Object.entries(old)){const key={state:'MIZAN_STATE_DIR',password:'MIZAN_ADMIN_PASSWORD',config:'MIZAN_CONFIG'}[k];if(v===undefined)delete process.env[key];else process.env[key]=v;}});
 assert.equal(runtime.audit.file,path.join(state,'audit.jsonl'));assert.equal(fs.existsSync(runtime.audit.file),true);
});


test('HTTP root serves a landing page with the service entry points',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-http-root-'));const old={state:process.env.MIZAN_STATE_DIR,public:process.env.MIZAN_PUBLIC_URL,password:process.env.MIZAN_ADMIN_PASSWORD};process.env.MIZAN_STATE_DIR=path.join(tmp,'state');process.env.MIZAN_ADMIN_PASSWORD='test-only-password';delete process.env.MIZAN_PUBLIC_URL;
 const root=path.join(tmp,'root');fs.mkdirSync(root);const runtime=await startHttpServer(validatePolicy({profile:'balanced',roots:[root]}),{host:'127.0.0.1',port:0,admin:true,oauth:false});await once(runtime.server,'listening');
 t.after(async()=>{await runtime.close();fs.rmSync(tmp,{recursive:true,force:true});if(old.state===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=old.state;if(old.public===undefined)delete process.env.MIZAN_PUBLIC_URL;else process.env.MIZAN_PUBLIC_URL=old.public;if(old.password===undefined)delete process.env.MIZAN_ADMIN_PASSWORD;else process.env.MIZAN_ADMIN_PASSWORD=old.password;});
 const address=runtime.server.address(),base=`http://127.0.0.1:${address.port}`,response=await fetch(base+'/');assert.equal(response.status,200);assert.ok(response.headers.get('content-type').includes('text/html'));const body=await response.text();assert.ok(body.includes('Mizan Workspace'));assert.ok(body.includes('href="/lc"'));assert.ok(body.includes('href="/account"'));assert.ok(body.includes('href="/admin/login"'));assert.ok(body.includes('href="/healthz"'));
});


test('Fly health check accepts the private Machine Host header',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-fly-health-'));const old={state:process.env.MIZAN_STATE_DIR,public:process.env.MIZAN_PUBLIC_URL,password:process.env.MIZAN_ADMIN_PASSWORD};
 process.env.MIZAN_STATE_DIR=path.join(tmp,'state');process.env.MIZAN_PUBLIC_URL='https://mizan-ws.fly.dev';process.env.MIZAN_ADMIN_PASSWORD='test-only-password';
 const root=path.join(tmp,'root');fs.mkdirSync(root);const runtime=await startHttpServer(validatePolicy({profile:'balanced',roots:[root]}),{host:'127.0.0.1',port:0,admin:true,oauth:false});await once(runtime.server,'listening');
 t.after(async()=>{await runtime.close();fs.rmSync(tmp,{recursive:true,force:true});if(old.state===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=old.state;if(old.public===undefined)delete process.env.MIZAN_PUBLIC_URL;else process.env.MIZAN_PUBLIC_URL=old.public;if(old.password===undefined)delete process.env.MIZAN_ADMIN_PASSWORD;else process.env.MIZAN_ADMIN_PASSWORD=old.password;});
 const address=runtime.server.address(),response=await fetch(`http://127.0.0.1:${address.port}/healthz`,{headers:{host:'fdaa::1234:8787'}});assert.equal(response.status,200);const body=await response.json();assert.equal(body.ok,true);assert.equal(body.service,'mizan-workspace-mcp');
});
