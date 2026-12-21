import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {startHttpServer} from '../src/http.js';

const jsonResponse=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
function localRequest(port,url,options={}){return new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port,path:url,method:options.method||'GET',headers:{host:'mcp.test',...(options.headers||{})}},res=>{const chunks=[];res.on('data',x=>chunks.push(x));res.on('end',()=>{const bytes=Buffer.concat(chunks).toString('utf8'),headers={get:name=>{const value=res.headers[String(name).toLowerCase()];return Array.isArray(value)?value.join(', '):value||null;}};resolve({status:res.statusCode,headers,text:async()=>bytes,json:async()=>JSON.parse(bytes)});});});req.on('error',reject);if(options.body!==undefined)req.write(String(options.body));req.end();});}

test('GitHub OAuth enforces PKCE, account allowlist, redirect exactness, token rotation and revocation without live network',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-oauth-')),root=path.join(tmp,'root');fs.mkdirSync(root);
 const saved={MIZAN_STATE_DIR:process.env.MIZAN_STATE_DIR,MIZAN_ADMIN_PASSWORD:process.env.MIZAN_ADMIN_PASSWORD,MIZAN_GITHUB_CLIENT_SECRET:process.env.MIZAN_GITHUB_CLIENT_SECRET,MIZAN_PUBLIC_URL:process.env.MIZAN_PUBLIC_URL};
 process.env.MIZAN_STATE_DIR=path.join(tmp,'state');process.env.MIZAN_ADMIN_PASSWORD='local-test-password';process.env.MIZAN_GITHUB_CLIENT_SECRET='fake-test-secret';process.env.MIZAN_PUBLIC_URL='https://mcp.test';
 const policy=validatePolicy({profile:'balanced',roots:[root],oauth:{githubClientId:'github-client-id',githubScopes:['read:user'],allowedLogins:['alice']}});
 const probe=http.createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 const app=await startHttpServer(policy,{host:'127.0.0.1',port,admin:true,oauth:true});await once(app.server,'listening');
 t.after(async()=>{await app.close();fs.rmSync(tmp,{recursive:true,force:true});for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 const realFetch=globalThis.fetch;let githubLogin='alice';globalThis.fetch=async(input,options={})=>{const url=String(input);if(url==='https://github.com/login/oauth/access_token')return jsonResponse({access_token:'fake-github-user-token'});if(url==='https://api.github.com/user')return jsonResponse({login:githubLogin,id:42});if(url==='https://api.github.com/user/emails')return jsonResponse([{email:'alice@example.test',verified:true,primary:true}]);return realFetch(input,options);};t.after(()=>{globalThis.fetch=realFetch;});
 const req=(url,options={})=>localRequest(port,url,options);
 const reg=await req('/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:'Claude-like test',redirect_uris:['https://claude.ai/api/mcp/auth_callback'],token_endpoint_auth_method:'none'})});assert.equal(reg.status,201);const client=await reg.json();
 const bad=await req('/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({redirect_uris:['https://attacker.example/callback']})});assert.equal(bad.status,400);
 const verifier=crypto.randomBytes(32).toString('base64url'),challenge=crypto.createHash('sha256').update(verifier).digest('base64url');const query=new URLSearchParams({client_id:client.client_id,redirect_uri:'https://claude.ai/api/mcp/auth_callback',response_type:'code',code_challenge:challenge,code_challenge_method:'S256',state:'client-state'});
 const auth=await req(`/oauth/authorize?${query}`);assert.equal(auth.status,302);const github=new URL(auth.headers.get('location'));assert.equal(github.hostname,'github.com');assert.equal(github.searchParams.get('scope'),'read:user');const cookie=auth.headers.get('set-cookie').split(';')[0];const flow=github.searchParams.get('state');
 const callback=await req(`/oauth/github/callback?flow=${flow}&state=${flow}&code=mock-code`,{headers:{cookie}});assert.equal(callback.status,302);const clientRedirect=new URL(callback.headers.get('location'));assert.equal(clientRedirect.origin+clientRedirect.pathname,'https://claude.ai/api/mcp/auth_callback');assert.equal(clientRedirect.searchParams.get('state'),'client-state');const code=clientRedirect.searchParams.get('code');assert.ok(code);
 const wrong=await req('/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,redirect_uri:'https://claude.ai/api/mcp/auth_callback',code,code_verifier:crypto.randomBytes(32).toString('base64url')})});assert.equal(wrong.status,400);
 const tokenRes=await req('/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client.client_id,redirect_uri:'https://claude.ai/api/mcp/auth_callback',code,code_verifier:verifier})});assert.equal(tokenRes.status,200);const tokens=await tokenRes.json();assert.ok(tokens.access_token);assert.ok(tokens.refresh_token);
 const rotatedRes=await req('/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',client_id:client.client_id,refresh_token:tokens.refresh_token})});assert.equal(rotatedRes.status,200);const rotated=await rotatedRes.json();assert.notEqual(rotated.refresh_token,tokens.refresh_token);
 const reused=await req('/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',client_id:client.client_id,refresh_token:tokens.refresh_token})});assert.equal(reused.status,400);
 const revoke=await req('/revoke',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:client.client_id,token:rotated.refresh_token})});assert.equal(revoke.status,200);
 githubLogin='mallory';const secondQuery=new URLSearchParams({client_id:client.client_id,redirect_uri:'https://claude.ai/api/mcp/auth_callback',response_type:'code',code_challenge:challenge,code_challenge_method:'S256',state:'deny-me'});const deniedAuth=await req(`/oauth/authorize?${secondQuery}`);const deniedCookie=deniedAuth.headers.get('set-cookie').split(';')[0],deniedFlow=new URL(deniedAuth.headers.get('location')).searchParams.get('state');const denied=await req(`/oauth/github/callback?flow=${deniedFlow}&state=${deniedFlow}&code=mock-code`,{headers:{cookie:deniedCookie}});assert.equal(denied.status,403);
});
