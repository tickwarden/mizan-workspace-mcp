import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {startHttpServer} from '../src/http.js';

test('HTTP streamable transport supports authenticated SSE GET and session DELETE without crossing user grants',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-http-stream-')),root=path.join(tmp,'root');fs.mkdirSync(root);const previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=path.join(tmp,'state');
 const app=await startHttpServer(validatePolicy({profile:'balanced',roots:[root]}),{host:'127.0.0.1',port:0,admin:false,oauth:false});await once(app.server,'listening');t.after(async()=>{await app.close();fs.rmSync(tmp,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});
 const base=`http://127.0.0.1:${app.server.address().port}`,token='alice-token-'+'a'.repeat(32);app.state.addGrant({access:token,refresh:'alice-refresh-'+'a'.repeat(32),sub:'github:alice',login:'alice',session:'grant-alice',clientId:'client'});
 const initialize=await fetch(base+'/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}})});assert.equal(initialize.status,200);const session=initialize.headers.get('mcp-session-id');assert.ok(session);
 const missing=await fetch(base+'/mcp',{method:'GET',headers:{'mcp-session-id':session,accept:'text/event-stream'}});assert.equal(missing.status,401);assert.match(missing.headers.get('www-authenticate'),/resource_metadata/);
 const wrongAccept=await fetch(base+'/mcp',{method:'GET',headers:{authorization:`Bearer ${token}`,'mcp-session-id':session,accept:'application/json'}});assert.equal(wrongAccept.status,406);
 const stream=await fetch(base+'/mcp',{method:'GET',headers:{authorization:`Bearer ${token}`,'mcp-session-id':session,accept:'text/event-stream'}});assert.equal(stream.status,200);assert.match(stream.headers.get('content-type'),/text\/event-stream/);const reader=stream.body.getReader();const first=await reader.read();assert.match(new TextDecoder().decode(first.value),/mizan-stream-ready/);
 const other='bob-token-'+'b'.repeat(32);app.state.addGrant({access:other,refresh:'bob-refresh-'+'b'.repeat(32),sub:'github:bob',login:'bob',session:'grant-bob',clientId:'client'});const deniedDelete=await fetch(base+'/mcp',{method:'DELETE',headers:{authorization:`Bearer ${other}`,'mcp-session-id':session}});assert.equal(deniedDelete.status,404);
 const ping=await fetch(base+'/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'mcp-session-id':session,'mcp-protocol-version':'2025-11-25','content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'ping'})});assert.equal(ping.status,200);assert.deepEqual((await ping.json()).result,{});
 const deleted=await fetch(base+'/mcp',{method:'DELETE',headers:{authorization:`Bearer ${token}`,'mcp-session-id':session}});assert.equal(deleted.status,204);const ended=await reader.read();assert.equal(ended.done,true);
 const stale=await fetch(base+'/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'mcp-session-id':session,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:3,method:'ping'})});assert.equal(stale.status,404);
});
