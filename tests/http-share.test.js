import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {startHttpServer} from '../src/http.js';

test('HTTP MCP shares return capability downloads and per-share revocation takes effect',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-http-share-'));const previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=path.join(tmp,'state');
 const root=path.join(tmp,'root');fs.mkdirSync(root);const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true}});const runtime=await startHttpServer(policy,{host:'127.0.0.1',port:0,admin:false,oauth:false});await once(runtime.server,'listening');
 t.after(async()=>{await runtime.close();fs.rmSync(tmp,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});
 const address=runtime.server.address(),base=`http://127.0.0.1:${address.port}`,token=crypto.randomBytes(32).toString('base64url');runtime.state.addGrant({access:token,refresh:crypto.randomBytes(32).toString('base64url'),sub:'local:test',login:'test',session:'grant-share',clientId:'test-client'});
 const init=await fetch(base+'/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}})});assert.equal(init.status,200);const sid=init.headers.get('mcp-session-id');
 const call=async(id,name,args={})=>{const r=await fetch(base+'/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','mcp-session-id':sid,'mcp-protocol-version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}})});assert.equal(r.status,200);return(await r.json()).result;};
 await call(2,'mizan_write',{path:'share.txt',content:'downloadable snapshot'});
 const created=await call(3,'mizan_share',{path:'share.txt',ttl_minutes:5});const info=JSON.parse(created.content[0].text);const parsed=new URL(info.url);assert.equal(parsed.origin,base);assert.match(parsed.pathname,/^\/share\/[A-Za-z0-9_-]{43}$/);
 const downloaded=await fetch(info.url);assert.equal(downloaded.status,200);assert.equal(await downloaded.text(),'downloadable snapshot');assert.match(downloaded.headers.get('content-disposition'),/^attachment;/);
 const revoke=await call(4,'mizan_share',{action:'revoke',id:info.id});assert.equal(revoke.isError,undefined);assert.equal((await fetch(info.url)).status,404);
});

test('HTTP share URL and owner-scoped listing survive an MCP server restart',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-http-share-restart-')),previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=path.join(tmp,'state');const root=path.join(tmp,'root');fs.mkdirSync(root);const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true}});const token=crypto.randomBytes(32).toString('base64url'),session='grant-restart';
 let runtime=await startHttpServer(policy,{host:'127.0.0.1',port:0,admin:false,oauth:false});await once(runtime.server,'listening');let port=runtime.server.address().port,base=`http://127.0.0.1:${port}`;runtime.state.addGrant({access:token,refresh:crypto.randomBytes(32).toString('base64url'),sub:'local:restart',login:'restart',session,clientId:'restart-client'});
 t.after(async()=>{await runtime.close();fs.rmSync(tmp,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});
 const initialize=async()=>{const r=await fetch(base+'/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}})});assert.equal(r.status,200);return r.headers.get('mcp-session-id');};let sid=await initialize();
 const call=async(id,name,args={})=>{const r=await fetch(base+'/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','mcp-session-id':sid,'mcp-protocol-version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}})});assert.equal(r.status,200);return(await r.json()).result;};
 await call(2,'mizan_write',{path:'persist.txt',content:'survives restart'});const created=await call(3,'mizan_share',{path:'persist.txt',ttl_minutes:5}),info=JSON.parse(created.content[0].text),url=info.url;
 await runtime.close();runtime=await startHttpServer(policy,{host:'127.0.0.1',port:0,admin:false,oauth:false});await once(runtime.server,'listening');port=runtime.server.address().port;base=`http://127.0.0.1:${port}`;const pathOnly=new URL(url).pathname;
 const list=await call(4,'mizan_share',{action:'list'});assert.equal(JSON.parse(list.content[0].text).shares.length,1);const downloaded=await fetch(base+pathOnly);assert.equal(downloaded.status,200);assert.equal(await downloaded.text(),'survives restart');
 const revoke=await call(5,'mizan_share',{action:'revoke',id:info.id});assert.equal(revoke.isError,undefined);assert.equal((await fetch(base+pathOnly)).status,404);
});
