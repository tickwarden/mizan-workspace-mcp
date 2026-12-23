import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {InputStore} from '../src/input.js';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';

async function serveStore(t,store){const server=http.createServer(async(req,res)=>{const u=new URL(req.url,'http://local');if(!await store.handle(req,res,u.pathname,`http://127.0.0.1:${server.address().port}`)){res.writeHead(404);res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));return`http://127.0.0.1:${server.address().port}`;}

test('single-use browser input form keeps secret answers out of MCP views and masks shell output',async t=>{
 const baseDir=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-input-'));t.after(()=>fs.rmSync(baseDir,{recursive:true,force:true}));const root=path.join(baseDir,'root');fs.mkdirSync(root);const policy=validatePolicy({profile:'balanced',roots:[root],shell:{enabled:true,allowCommands:['printenv'],envAllow:['PATH']}});const inputs=new InputStore(),base=await serveStore(t,inputs),engine=new ToolEngine(policy,null,{owner:'test',session:'input',inputs,inputOwner:'owner-a',inputBaseUrl:base});
 const created=await engine.call('mizan_user_input',{title:'Credentials',fields:[{name:'token',title:'Access token',secret:true},{name:'region',title:'Region',choices:['west','east']}]});const request=JSON.parse(created.content[0].text);assert.equal(request.status,'pending');const page=await fetch(request.url);assert.equal(page.status,200);const html=await page.text();assert.match(html,/type="password"/);assert.doesNotMatch(html,/<script/i);
 const post=await fetch(request.url,{method:'POST',headers:{origin:base,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({'field_token':'secret-value-12345','field_region':'west'})});assert.equal(post.status,200);const view=await engine.call('mizan_user_input',{action:'get',request_id:request.request_id});const result=JSON.parse(view.content[0].text);assert.equal(result.status,'ready');assert.equal(result.values.token,null);assert.equal(result.values.region,'west');
 const shell=await engine.call('mizan_shell',{argv:['printenv','MIZAN_USER_INPUT_TOKEN'],inherit_user_input:true});assert.equal(shell.isError,undefined);assert.match(shell.content[0].text,/\[redacted:MIZAN_USER_INPUT\]/);assert.doesNotMatch(shell.content[0].text,/secret-value-12345/);
 const closed=await fetch(request.url);assert.equal(closed.status,409);await engine.call('mizan_user_input',{action:'clear',request_id:request.request_id});
});

test('ask supports multi-select and custom answer; requests remain owner-scoped',async t=>{
 const store=new InputStore(),base='https://mcp.example';const request=store.create('owner-a',base,{question:'Choose environments',options:['dev','prod'],multi:true,allow_custom:true},{mode:'ask'});assert.throws(()=>store.get('owner-b',request.request_id),/input_request_not_found/);
 const server=http.createServer(async(req,res)=>{await store.handle(req,res,new URL(req.url,'http://x').pathname,base);});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const pending=store.wait('owner-a',request.request_id,2000);const body=new URLSearchParams();body.append('selected','dev');body.append('selected','prod');body.set('custom','staging');const sent=await fetch(`http://127.0.0.1:${server.address().port}/ui/input/${request.request_id}`,{method:'POST',headers:{origin:base,'content-type':'application/x-www-form-urlencoded'},body});assert.equal(sent.status,200);const waited=await pending;assert.equal(waited.status,'ready');assert.deepEqual(store.view(waited).selected,['dev','prod']);assert.equal(store.view(waited).custom,'staging');
});

test('interactive tools are hidden on stdio and list only names/status',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-input-stdio-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const p=validatePolicy({roots:[root]});const stdio=new ToolEngine(p,null);assert.equal(stdio.definitions().some(x=>x.name==='mizan_ask'),false);const inputs=new InputStore();const httpEngine=new ToolEngine(p,null,{inputs,inputOwner:'owner',inputBaseUrl:'https://mcp.example'});const listed=await httpEngine.call('mizan_user_input',{action:'list'});assert.deepEqual(JSON.parse(listed.content[0].text).requests,[]);
});

test('array fields with choices can be answered in single and multi-field forms',async t=>{
 const store=new InputStore(),base=await serveStore(t,store),send=(id,pairs)=>fetch(`${base}/ui/input/${id}`,{method:'POST',headers:{origin:base,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(pairs)});
 const single=store.create('o',base,{title:'Pick',kind:'array',choices:['x','y']});
 assert.match(await(await fetch(`${base}/ui/input/${single.request_id}`)).text(),/type="checkbox"/);
 assert.equal((await send(single.request_id,[['field_value','x'],['field_value','y']])).status,200);assert.deepEqual(store.view(store.get('o',single.request_id)).value,['x','y']);
 const many=store.create('o',base,{title:'Pick',fields:[{name:'f',title:'F',kind:'array',choices:['x','y']}]});
 assert.equal((await send(many.request_id,[])).status,400);
 assert.equal((await send(many.request_id,[['field_f','x']])).status,200);assert.deepEqual(store.view(store.get('o',many.request_id)).values.f,['x']);
});
