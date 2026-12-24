// AI-written tests (Claude). See CREDITS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {LocalAccounts} from '../src/accounts.js';
import {startHttpServer} from '../src/http.js';
import {resolveCimdClient,clearCimdCache} from '../src/oauth-cimd.js';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mizan-lc-'));
const PASSWORD='long-enough-pass-42';

test('/lc URL with connectorSignIn off: discovery, owner-only sign-in, portless loopback and a refresh token that outlives the code',async t=>{
  process.env.MIZAN_STATE_DIR=tmp();process.env.MIZAN_ADMIN_PASSWORD='admin-password-for-test';
  const accounts=new LocalAccounts();await accounts.create('ada',PASSWORD);await accounts.create('bob',PASSWORD);
  const app=await startHttpServer(validatePolicy({roots:[tmp()],oauth:{localAccounts:true,connectorSignIn:false}}),{port:0});await once(app.server,'listening');
  t.after(async()=>{await app.close();delete process.env.MIZAN_ADMIN_PASSWORD;});
  const base=`http://127.0.0.1:${app.server.address().port}`,lc=`/lc/${accounts.connector('ada')}`;
  const ping=token=>fetch(base+lc,{method:'POST',headers:token?{authorization:`Bearer ${token}`}:{},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})});

  const anonymous=await ping();assert.equal(anonymous.status,401);
  assert.match(anonymous.headers.get('www-authenticate'),new RegExp(`oauth-protected-resource${lc}"`));
  const metadata=await (await fetch(`${base}/.well-known/oauth-protected-resource${lc}`)).json();
  assert.ok(metadata.resource.endsWith(lc));
  assert.equal((await fetch(`${base}/.well-known/oauth-protected-resource`)).status,200);

  const client=await (await fetch(`${base}/register`,{method:'POST',body:JSON.stringify({redirect_uris:['http://localhost/callback']})})).json();
  const redirect='http://localhost:3118/callback';
  const verifier=crypto.randomBytes(32).toString('base64url'),challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
  const page=await fetch(`${base}/oauth/authorize?${new URLSearchParams({client_id:client.client_id,redirect_uri:redirect,response_type:'code',code_challenge_method:'S256',code_challenge:challenge,resource:base+lc})}`);
  assert.equal(page.status,200);
  const flow=(await page.text()).match(/name="flow" value="([^"]+)"/)[1],cookie=page.headers.get('set-cookie').split(';')[0];
  const submit=user=>fetch(`${base}/oauth/local`,{method:'POST',redirect:'manual',headers:{cookie},body:new URLSearchParams({flow,user,password:PASSWORD})});
  assert.equal((await submit('bob')).status,401);
  const done=await submit('ada');assert.equal(done.status,302);
  const code=new URL(done.headers.get('location')).searchParams.get('code');
  const tokens=await (await fetch(`${base}/token`,{method:'POST',body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,redirect_uri:redirect,code,code_verifier:verifier})})).json();
  assert.equal((await ping(tokens.access_token)).status,200);
  assert.ok(app.state.refresh(tokens.refresh_token).refreshExpires>Date.now()+29*24*3600_000);

  accounts.rotateConnector('ada');
  assert.equal((await ping(tokens.access_token)).status,404);
});

/** Mizan on a free port with the accounts ada and bob. `enter` signs in the way Claude does, without a password. */
async function server(t,{options={},...policy}={}){
  const names=['MIZAN_STATE_DIR','MIZAN_ADMIN_PASSWORD','MIZAN_PUBLIC_URL'],before=names.map(x=>process.env[x]);process.env.MIZAN_STATE_DIR=tmp();process.env.MIZAN_ADMIN_PASSWORD='admin-password-for-test';
  const accounts=new LocalAccounts();await accounts.create('ada',PASSWORD);await accounts.create('bob',PASSWORD);
  const app=await startHttpServer(validatePolicy({roots:[tmp()],oauth:{localAccounts:true},...policy}),{port:0,...options});await once(app.server,'listening');
  t.after(async()=>{await app.close();names.forEach((x,i)=>{if(before[i]===undefined)delete process.env[x];else process.env[x]=before[i];});});
  const base=`http://127.0.0.1:${app.server.address().port}`,redirect='https://claude.ai/api/mcp/auth_callback',verifier=crypto.randomBytes(32).toString('base64url');
  const {client_id}=await(await fetch(`${base}/register`,{method:'POST',body:JSON.stringify({redirect_uris:[redirect]})})).json(),form=async(route,body)=>{const r=await fetch(base+route,{method:'POST',body:new URLSearchParams(body)});return{status:r.status,...await r.json()};};
  const authorize=(resource,more={})=>fetch(`${base}/oauth/authorize?${new URLSearchParams({client_id,redirect_uri:redirect,response_type:'code',code_challenge_method:'S256',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),state:'st',resource,...more})}`,{redirect:'manual'});
  const exchange=code=>form('/token',{grant_type:'authorization_code',client_id,redirect_uri:redirect,code,code_verifier:verifier}),refresh=refresh_token=>form('/token',{grant_type:'refresh_token',client_id,refresh_token});
  const enter=async lc=>{const page=await authorize(base+lc);assert.equal(page.status,302);const to=new URL(page.headers.get('location'));assert.equal(to.origin+to.pathname,redirect);assert.equal(to.searchParams.get('state'),'st');const code=to.searchParams.get('code');return{code,...await exchange(code)};};
  const ping=async(route,token,headers={})=>(await fetch(base+route,{method:'POST',headers:{authorization:`Bearer ${token}`,...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})})).status;
  return{app,base,accounts,authorize,exchange,refresh,enter,ping};
}
test('/lc URL: it signs in by itself, only its own account, and only with the right key',async t=>{
  const s=await server(t),ada=`/lc/${s.accounts.connector('ada')}`,bob=`/lc/${s.accounts.connector('bob')}`,tokens=await s.enter(ada);
  assert.equal(await s.ping(ada,tokens.access_token),200);assert.equal(await s.ping('/mcp',tokens.access_token),200);assert.equal(await s.ping(bob,tokens.access_token),401);assert.equal(s.app.state.access(tokens.access_token).login,'ada');
  assert.equal((await s.refresh(tokens.refresh_token)).status,200);assert.equal((await s.enter(`${ada}/mcp`)).status,200);
  assert.equal((await s.authorize(`${s.base}/lc/${'x'.repeat(32)}`)).status,400);const plain=await s.authorize(`${s.base}/mcp`);assert.equal(plain.status,200);assert.match(await plain.text(),/Sign in to Mizan/);
  assert.equal((await s.authorize(s.base+ada,{redirect_uri:'https://evil.example/cb'})).status,400);assert.equal((await s.authorize(s.base+ada,{code_challenge:'short'})).status,400);
});
test('/lc URL: a new URL or a new password ends what the old URL signed in',async t=>{
  const s=await server(t),lc=()=>`/lc/${s.accounts.connector('ada')}`,old=lc(),one=await s.enter(old);s.accounts.rotateConnector('ada');
  assert.equal(await s.ping('/mcp',one.access_token),401);assert.equal((await s.refresh(one.refresh_token)).error,'invalid_grant');assert.equal((await s.authorize(s.base+old)).status,400);
  const before=lc(),two=await s.enter(before);assert.equal(await s.ping(before,two.access_token),200);await s.accounts.setPassword('ada','another-long-pass-77');assert.notEqual(lc(),before);assert.equal(await s.ping('/mcp',two.access_token),401);assert.equal((await s.authorize(s.base+before)).status,400);
  const waiting=new URL((await s.authorize(s.base+lc())).headers.get('location')).searchParams.get('code');s.accounts.rotateConnector('ada');const late=await s.exchange(waiting);assert.equal(await s.ping('/mcp',late.access_token),401);
});
test('an authorization code that is used again later ends the sign-in it gave; at once it is only refused',async t=>{
  const s=await server(t),lc=`/lc/${s.accounts.connector('ada')}`,tokens=await s.enter(lc);assert.equal((await s.exchange(tokens.code)).error,'invalid_grant');assert.equal(await s.ping(lc,tokens.access_token),200);
  s.app.state.access(tokens.access_token).usedAt-=31_000;assert.equal((await s.exchange(tokens.code)).error,'invalid_grant');assert.equal(await s.ping(lc,tokens.access_token),401);
});
test('a browser on an MCP address gets a page to read, a client still gets JSON',async t=>{
  const s=await server(t),lc=`/lc/${s.accounts.connector('ada')}`,open=(route,accept='text/html,*/*;q=0.8')=>fetch(s.base+route,{headers:{accept}});
  const page=await open('/mcp');assert.equal(page.status,401);assert.match(page.headers.get('www-authenticate'),/oauth-protected-resource\/mcp"/);assert.match(await page.text(),/This address works/);const own=await open(lc);assert.match(own.headers.get('www-authenticate'),new RegExp(`${lc}"`));assert.match(await own.text(),/signs in by itself/);
  const wrong=await open(`/lc/${'x'.repeat(32)}`);assert.equal(wrong.status,404);assert.match(await wrong.text(),/not valid/);assert.equal((await(await open('/mcp','text/event-stream')).json()).error,'invalid_token');
});
test('behind a quick tunnel: both names are accepted, others are not, and there is no event stream to wait for',async t=>{
  const s=await server(t,{options:{alsoLocal:true}}),port=s.app.server.address().port,lc=`/lc/${s.accounts.connector('ada')}`,name='quiet-name.trycloudflare.com';process.env.MIZAN_PUBLIC_URL=`https://${name}`;const tokens=await s.enter(lc);
  const ask=(host,{method='GET',route='/.well-known/oauth-authorization-server',headers={},body}={})=>new Promise((done,fail)=>{const req=http.request({host:'127.0.0.1',port,path:route,method,headers:{host,...headers}},async res=>{let text='';for await(const chunk of res)text+=chunk;done({status:res.statusCode,headers:res.headers,text});});req.on('error',fail);req.end(body);});
  assert.equal(JSON.parse((await ask(name)).text).issuer,`https://${name}`);assert.equal(JSON.parse((await ask(`127.0.0.1:${port}`)).text).issuer,s.base);assert.equal((await ask('evil.example')).status,421);
  const auth={authorization:`Bearer ${tokens.access_token}`},opened=await ask(name,{method:'POST',route:lc,headers:auth,body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'t',version:'1'}}})});assert.equal(opened.status,200);
  const stream=await ask(name,{route:lc,headers:{...auth,accept:'text/event-stream','mcp-session-id':opened.headers['mcp-session-id']}});assert.equal(stream.status,405);assert.equal(stream.headers.allow,'POST, DELETE');
});
test('without a tunnel a public server accepts only its public name',async t=>{
  const s=await server(t);process.env.MIZAN_PUBLIC_URL='https://mcp.example.com';assert.equal((await fetch(`${s.base}/account`)).status,421);assert.equal((await fetch(`${s.base}/healthz`)).status,200);
});

test('admin sign-out accepts a same-origin form post',async t=>{
  process.env.MIZAN_STATE_DIR=tmp();process.env.MIZAN_ADMIN_PASSWORD='admin-password-for-test';
  const app=await startHttpServer(validatePolicy({roots:[tmp()]}),{port:0});await once(app.server,'listening');
  t.after(async()=>{await app.close();delete process.env.MIZAN_ADMIN_PASSWORD;});
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const login=await fetch(`${base}/admin/login`,{method:'POST',redirect:'manual',body:new URLSearchParams({password:'admin-password-for-test'})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const page=await fetch(`${base}/admin`,{headers:{cookie}});
  assert.equal(page.headers.get('referrer-policy'),'same-origin');
  const csrf=(await page.text()).match(/name="csrf" value="([^"]+)"/)[1];
  const out=await fetch(`${base}/admin/logout`,{method:'POST',redirect:'manual',headers:{cookie,origin:base},body:new URLSearchParams({csrf})});
  assert.equal(out.status,303);
});

test('a ChatGPT client document that prefers another auth method but allows none is accepted',async()=>{
  clearCimdCache();
  const id='https://chatgpt.com/oauth/client.json';
  const body=JSON.stringify({client_id:id,redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect'],token_endpoint_auth_method:'private_key_jwt',token_endpoint_auth_methods_supported:['none','private_key_jwt']});
  const client=await resolveCimdClient(id,()=>true,async()=>({url:id,redirects:0,status:200,bytes:body.length,content_type:'application/json',body}));
  assert.equal(client?.id,id);
  clearCimdCache();
});
