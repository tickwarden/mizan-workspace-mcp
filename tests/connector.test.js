// AI-written tests (Claude). See CREDITS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {LocalAccounts} from '../src/accounts.js';
import {startHttpServer} from '../src/http.js';
import {resolveCimdClient,clearCimdCache} from '../src/oauth-cimd.js';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mizan-lc-'));
const PASSWORD='long-enough-pass-42';

test('/lc URL: discovery, owner-only sign-in, portless loopback and a refresh token that outlives the code',async t=>{
  process.env.MIZAN_STATE_DIR=tmp();process.env.MIZAN_ADMIN_PASSWORD='admin-password-for-test';
  const accounts=new LocalAccounts();await accounts.create('ada',PASSWORD);await accounts.create('bob',PASSWORD);
  const app=await startHttpServer(validatePolicy({roots:[tmp()],oauth:{localAccounts:true}}),{port:0});await once(app.server,'listening');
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
