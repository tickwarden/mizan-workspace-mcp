import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {ShareStore} from '../src/share.js';
import {handleJsonRpc} from '../src/mcp.js';

function fixture(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-share-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));const root=path.join(base,'root');fs.mkdirSync(root);fs.writeFileSync(path.join(root,'report.txt'),'snapshot text');const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true}});return{base,root,policy};}

test('share is a short-lived snapshot, returned as an MCP resource, and isolated to its owner',async t=>{
 const{root,policy}=fixture(t),shares=new ShareStore(),a=new ToolEngine(policy,null,{shares,shareOwner:'grant-a'}),b=new ToolEngine(policy,null,{shares,shareOwner:'grant-b'});
 const created=await a.call('mizan_share',{path:'report.txt',ttl_minutes:10});assert.equal(created.isError,undefined);assert.equal(created.content[1].type,'resource');const resource=created.content[1].resource;assert.equal(Buffer.from(resource.blob,'base64').toString(),'snapshot text');
 fs.writeFileSync(path.join(root,'report.txt'),'changed after sharing');fs.writeFileSync(path.join(root,'secret.txt'),`ghp_${'A'.repeat(40)}`);assert.match((await a.call('mizan_share',{path:'secret.txt'})).content[0].text,/possible_secret_detected/);const listed=await handleJsonRpc(a,{jsonrpc:'2.0',id:1,method:'resources/list'});assert.equal(listed.result.resources.length,1);const read=await handleJsonRpc(a,{jsonrpc:'2.0',id:2,method:'resources/read',params:{uri:resource.uri}});assert.equal(Buffer.from(read.result.contents[0].blob,'base64').toString(),'snapshot text');
 const denied=await handleJsonRpc(b,{jsonrpc:'2.0',id:3,method:'resources/read',params:{uri:resource.uri}});assert.equal(denied.error.code,-32002);const bList=await b.call('mizan_share',{action:'list'});assert.deepEqual(JSON.parse(bList.content[0].text).shares,[]);
 const id=JSON.parse(created.content[0].text).id;await a.call('mizan_share',{action:'revoke',id});assert.equal(a.shareResources().length,0);
});

test('HTTP download uses a random capability URL, safe attachment headers, and supports HEAD',async t=>{
 const{policy}=fixture(t),shares=new ShareStore(),engine=new ToolEngine(policy,null,{shares,shareOwner:'http-session',shareBaseUrl:'http://127.0.0.1'});const result=await engine.call('mizan_share',{path:'report.txt'});const url=JSON.parse(result.content[0].text).url;assert.match(url,/^http:\/\/127\.0\.0\.1\/share\/[A-Za-z0-9_-]{43}$/);const pathname=new URL(url).pathname;
 const server=http.createServer((req,res)=>{if(!shares.download(req,res,req.url)){res.writeHead(404);res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));const address=server.address();const base=`http://127.0.0.1:${address.port}`;
 const get=await fetch(base+pathname);assert.equal(get.status,200);assert.equal(get.headers.get('content-disposition')?.startsWith('attachment;'),true);assert.equal(get.headers.get('cache-control'),'private, no-store');assert.equal(get.headers.get('x-content-type-options'),'nosniff');assert.equal(await get.text(),'snapshot text');
 const head=await fetch(base+pathname,{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
 const id=pathname.split('/').at(-1);shares.revoke('http-session',id);assert.equal((await fetch(base+pathname)).status,404);
});

test('share ids expire and no longer appear in resources',async t=>{
 const{policy}=fixture(t);let now=10_000;const shares=new ShareStore(()=>now),engine=new ToolEngine(policy,null,{shares,shareOwner:'owner'});const created=await engine.call('mizan_share',{path:'report.txt',ttl_minutes:1});assert.equal(engine.shareResources().length,1);now+=60_001;assert.equal(engine.shareResources().length,0);assert.equal(shares.list('owner').length,0);assert.equal(shareIds(created),true);
});
function shareIds(result){return /^[A-Za-z0-9_-]{43}$/.test(JSON.parse(result.content[0].text).id);}
