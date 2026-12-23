import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';

// These run the real CLI as a separate process: the failures they cover only appear when the process is replaced.
const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url)),PASSWORD='test-only-password',REDIRECT='http://localhost:5555/cb';
const freePort=async()=>{const s=net.createServer().listen(0,'127.0.0.1');await once(s,'listening');const{port}=s.address();s.close();await once(s,'close');return port;};
const cookieOf=res=>res.headers.get('set-cookie').split(';')[0];
const form=(url,body,headers={})=>fetch(url,{method:'POST',redirect:'manual',headers:{'content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams(body)});

async function setup(t){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-restart-')),port=await freePort(),base=`http://127.0.0.1:${port}`;fs.mkdirSync(path.join(tmp,'ws'));
 fs.writeFileSync(path.join(tmp,'config.json'),JSON.stringify({profile:'balanced',roots:[path.join(tmp,'ws')],oauth:{localAccounts:true},admin:{host:'127.0.0.1',port}}));
 const s={base,port,log:'',child:null};
 s.start=async(password=PASSWORD)=>{s.child=spawn(process.execPath,[cli,'serve','--http'],{env:{PATH:process.env.PATH,MIZAN_STATE_DIR:path.join(tmp,'state'),MIZAN_CONFIG:path.join(tmp,'config.json'),MIZAN_PUBLIC_URL:base,MIZAN_ADMIN_PASSWORD:password}});s.child.stderr.on('data',d=>{s.log+=d;});for(let i=0;i<100;i++){try{if((await fetch(base+'/healthz')).ok)return;}catch{}await new Promise(r=>setTimeout(r,50));}throw new Error(`server did not start: ${s.log}`);};
 s.stop=async(signal='SIGTERM')=>{const exited=once(s.child,'exit');s.child.kill(signal);const[code]=await exited;return code;};
 t.after(async()=>{if(s.child.exitCode===null&&s.child.signalCode===null)await s.stop('SIGKILL');fs.rmSync(tmp,{recursive:true,force:true});});
 await s.start();return s;
}
async function adminSession(s){const res=await form(s.base+'/admin/login',{password:PASSWORD});assert.equal(res.status,303);return cookieOf(res);}
async function invite(s,cookie){const page=await(await fetch(s.base+'/admin',{headers:{cookie}})).text(),csrf=/const csrf="([^"]+)"/.exec(page)[1];const res=await fetch(s.base+'/admin/api/accounts',{method:'POST',headers:{cookie,'x-csrf-token':csrf,origin:s.base,'content-type':'application/json'},body:JSON.stringify({action:'invite'})});return(await res.json()).invite;}

test('a sign-in started before a restart finishes after it, and codes stay single-use',async t=>{
 const s=await setup(t),code=await invite(s,await adminSession(s));
 const client=await(await fetch(s.base+'/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({client_name:'t',redirect_uris:[REDIRECT]})})).json();
 const verifier=crypto.randomBytes(40).toString('base64url'),challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
 const page=await fetch(s.base+'/oauth/authorize?'+new URLSearchParams({client_id:client.client_id,redirect_uri:REDIRECT,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',state:'x'}));
 const flow=/name="flow" value="([^"]+)"/.exec(await page.text())[1],cookie=cookieOf(page);
 await s.stop('SIGKILL');await s.start();
 const signed=await form(s.base+'/oauth/local',{flow,user:'alice',password:'correct horse 42!',invite:code},{cookie});assert.equal(signed.status,302);
 const authCode=new URL(signed.headers.get('location')).searchParams.get('code');
 await s.stop('SIGKILL');await s.start();
 assert.match(s.log,/1 local account\(s\)/);
 const exchange=()=>form(s.base+'/token',{grant_type:'authorization_code',code:authCode,client_id:client.client_id,redirect_uri:REDIRECT,code_verifier:verifier});
 const token=await exchange();assert.equal(token.status,200);assert.ok((await token.json()).access_token);
 await s.stop();await s.start();
 assert.equal((await exchange()).status,400);
});

test('an admin session survives a restart but not an admin password change',async t=>{
 const s=await setup(t),cookie=await adminSession(s),status=async()=>(await fetch(s.base+'/admin',{headers:{cookie},redirect:'manual'})).status;
 await s.stop();await s.start();assert.equal(await status(),200);
 await s.stop();await s.start('another-password');assert.notEqual(await status(),200);
});

test('SIGTERM stops the server promptly while a client holds a connection open',async t=>{
 const s=await setup(t);
 // Headers announce a body that never arrives, so the request stays active like a long poll or an event stream.
 const req=http.request({host:'127.0.0.1',port:s.port,method:'POST',path:'/register',headers:{'content-type':'application/json','content-length':100}});req.on('error',()=>{});req.write('{');await once(req,'socket');await new Promise(r=>setTimeout(r,200));
 const started=Date.now();assert.equal(await s.stop(),0);assert.ok(Date.now()-started<4000);
});

test('a stale token gets a challenge that tells the client how to sign in again',async t=>{
 const s=await setup(t),res=await fetch(s.base+'/mcp',{method:'POST',headers:{authorization:'Bearer stale','content-type':'application/json'},body:'{}'});
 assert.equal(res.status,401);assert.match(res.headers.get('www-authenticate')||'',/error="invalid_token".*resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/mcp"/);
});
