import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {spawn} from 'node:child_process';
import {handle} from '../deploy/actions/relay.js';
import {save,restore} from '../deploy/actions/state.js';
import {run,settings,watchHealth} from '../deploy/actions/serve.js';

const RELAY='https://relay.example',SECRET='s'.repeat(40),TUNNEL='https://abc.trycloudflare.com';
const kv=()=>{const m=new Map();return{get:async k=>m.get(k)??null,put:async(k,v)=>{m.set(k,v);}};};
const put=(env,body,token=SECRET)=>handle(new Request(`${RELAY}/__relay/origin`,{method:'PUT',headers:{authorization:`Bearer ${token}`},body}),env);
// Does what cloudflared does with --http-host-header.
const tunnelTo=(port,host)=>async request=>new Promise(async(resolve,reject)=>{
 const u=new URL(request.url),body=Buffer.from(await request.arrayBuffer());
 const req=http.request({host:'127.0.0.1',port,path:u.pathname+u.search,method:request.method,headers:{...Object.fromEntries(request.headers),host}},res=>{
  const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:{'content-type':res.headers['content-type']||''}})));
 });
 req.on('error',reject);req.end(body);
});

test('relay: only the secret holder sets a tunnel origin',async()=>{
 const env={RELAY:kv(),RELAY_SECRET:SECRET};
 assert.equal((await handle(new Request(`${RELAY}/mcp`),env)).status,503);
 assert.equal((await put(env,TUNNEL,'wrong')).status,403);
 assert.equal((await put(env,'https://evil.example')).status,400);
 assert.equal((await put(env,TUNNEL)).status,204);
 let seen;await handle(new Request(`${RELAY}/a?b=1`,{headers:{'x-mizan-client-ip':'spoof','cf-connecting-ip':'1.2.3.4'}}),env,async r=>{seen=r;return new Response('ok');});
 assert.equal(seen.url,`${TUNNEL}/a?b=1`);assert.equal(seen.headers.get('x-mizan-client-ip'),'1.2.3.4');
});

test('relay and server: the client registration survives a restart with restored state',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'relay-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const env={RELAY:kv(),RELAY_SECRET:SECRET};await put(env,TUNNEL);
 const boot=async data=>{
  let child,stopTunnel,up;const ready=new Promise(done=>{up=done;});
  const running=run({PATH:process.env.PATH,HOME:process.env.HOME,MIZAN_RELAY_URL:RELAY,MIZAN_RELAY_SECRET:SECRET,MIZAN_ALLOWED_LOGINS:'me',MIZAN_GITHUB_CLIENT_ID:'Iv1testclientid',MIZAN_GITHUB_CLIENT_SECRET:'x',MIZAN_DATA_DIR:data},{
   find:async()=>'fake',open:async()=>{const exited=new Promise(done=>{stopTunnel=done;});return{url:TUNNEL,exited,stop:()=>stopTunnel()};},
   wait:async()=>{for(let i=0;i<100;i++){try{if((await fetch('http://127.0.0.1:8787/healthz')).ok)return true;}catch{}await new Promise(d=>setTimeout(d,100));}return false;},
   fetcher:async(url,init)=>handle(new Request(url,init),env),start:(...a)=>child=spawn(...a),log:line=>{if(line.startsWith('Serving'))up();}});
  const failed=running.then(()=>null,e=>e);
  await Promise.race([ready,failed.then(e=>{throw e;})]);
  return{call:(p,init)=>handle(new Request(RELAY+p,init),env,tunnelTo(8787,'relay.example')),stop:async()=>{stopTunnel();await failed;assert.notEqual(child.exitCode===null&&child.signalCode===null,true);}};
 };
 const redirect='https://claude.ai/api/mcp/auth_callback';
 let server=await boot(path.join(base,'one'));
 const meta=await(await server.call('/.well-known/oauth-authorization-server')).json();assert.equal(meta.issuer,RELAY);
 const registered=await server.call('/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({redirect_uris:[redirect],client_name:'t'})});
 assert.equal(registered.status,201);const {client_id}=await registered.json();
 await server.stop();
 const sealed=path.join(base,'state.bin'),password='p'.repeat(24);
 save(path.join(base,'one'),sealed,password);
 assert.throws(()=>restore(sealed,path.join(base,'bad'),'q'.repeat(24)));
 restore(sealed,path.join(base,'two'),password);
 server=await boot(path.join(base,'two'));
 const query=new URLSearchParams({response_type:'code',client_id,redirect_uri:redirect,code_challenge:'a'.repeat(43),code_challenge_method:'S256',state:'xyz',resource:`${RELAY}/mcp`});
 const authorize=await server.call(`/oauth/authorize?${query}`);
 const page=await authorize.text();
 assert.ok(authorize.status<400,`${authorize.status} ${page.slice(0,200)}`);
 query.set('client_id','unknown-client');
 assert.ok((await server.call(`/oauth/authorize?${query}`)).status>=400);
 await server.stop();
});

const BASE_ENV={MIZAN_RELAY_URL:RELAY,MIZAN_RELAY_SECRET:SECRET,MIZAN_ALLOWED_LOGINS:'me',MIZAN_GITHUB_CLIENT_ID:'Iv1testclientid',MIZAN_GITHUB_CLIENT_SECRET:'x',MIZAN_DATA_DIR:fs.mkdtempSync(path.join(os.tmpdir(),'relay-data-'))};

test('serve: MIZAN_POLICY changes the policy, while sign-in, folders and the admin console stay fixed',()=>{
 const plain=settings(BASE_ENV).policy;
 assert.equal(plain.profile,'open');assert.equal(plain.shell.enabled,true);assert.equal(plain.network.enabled,true);
 const changed=settings({...BASE_ENV,MIZAN_POLICY:JSON.stringify({profile:'balanced',shell:{enabled:false},roots:['/etc'],oauth:{signup:'open',allowedLogins:['*']},admin:{port:9999}})}).policy;
 assert.equal(changed.profile,'balanced');
 assert.equal(changed.shell.enabled,false);
 assert.equal(changed.roots.length,1);assert.notEqual(changed.roots[0],'/etc');
 assert.equal(changed.oauth.signup,'off');assert.deepEqual(changed.oauth.allowedLogins,['me']);
 assert.equal(changed.admin.port,8787);
 assert.equal(changed.session.isolateWorkspaces,true);
});

test('serve: a MIZAN_POLICY that is not JSON or breaks the policy stops the run before it starts',()=>{
 assert.throws(()=>settings({...BASE_ENV,MIZAN_POLICY:'{profile'}),/MIZAN_POLICY must be JSON/);
 assert.throws(()=>settings({...BASE_ENV,MIZAN_POLICY:'[1]'}),/JSON object/);
 assert.throws(()=>settings({...BASE_ENV,MIZAN_POLICY:JSON.stringify({profile:'reckless'})}),/profile/);
 assert.throws(()=>settings({...BASE_ENV,MIZAN_POLICY:JSON.stringify({unknownKey:1})}));
});

test('serve: the health watch ends the run after three failed checks in a row and not before',async()=>{
 const answers=[{status:200,ok:true},{status:503,ok:false},{status:200,ok:true},{status:503,ok:false},{status:503,ok:false},{status:503,ok:false}];
 const seen=[];
 const fetcher=async url=>{seen.push(url);const a=answers.shift()??answers.at(-1);return new Response(JSON.stringify({ok:a.ok}),{status:a.status});};
 const result=await watchHealth(RELAY,{fetcher,every:1,limit:3});
 assert.equal(result,'health');
 assert.equal(seen.length,6);assert.ok(seen.every(u=>u===`${RELAY}/healthz`));
});

test('serve: the health watch stops when it is aborted',async()=>{
 const controller=new AbortController();
 const fetcher=async()=>new Response('{"ok":true}',{status:200});
 const pending=watchHealth(RELAY,{fetcher,every:5,signal:controller.signal});
 setTimeout(()=>controller.abort(),30);
 assert.equal(await pending,'stopped');
});
