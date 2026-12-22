// AI-assisted tests (Claude). See CREDITS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {LocalAccounts} from '../src/accounts.js';
import {startHttpServer} from '../src/http.js';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mizan-acc-'));
const PASSWORD='long-enough-pass-42';

test('invite sign-up, token use, refresh, and revocation by removal',async()=>{
  process.env.MIZAN_STATE_DIR=tmp();process.env.MIZAN_ADMIN_PASSWORD='admin-password-for-test';
  const accounts=new LocalAccounts();const invite=accounts.invite();
  const policy=validatePolicy({roots:[tmp()],oauth:{localAccounts:true}});
  const app=await startHttpServer(policy,{port:0});await new Promise(r=>app.server.once('listening',r));
  try{
    const base=`http://127.0.0.1:${app.server.address().port}`,redirect='http://127.0.0.1:5555/cb';
    const client=await (await fetch(`${base}/register`,{method:'POST',body:JSON.stringify({redirect_uris:[redirect]})})).json();
    const verifier=crypto.randomBytes(32).toString('base64url'),challenge=crypto.createHash('sha256').update(verifier).digest('base64url');
    const page=await fetch(`${base}/oauth/authorize?${new URLSearchParams({client_id:client.client_id,redirect_uri:redirect,response_type:'code',code_challenge_method:'S256',code_challenge:challenge,state:'s'})}`);
    const flow=(await page.text()).match(/name="flow" value="([^"]+)"/)[1],cookie=page.headers.get('set-cookie').split(';')[0];
    const submit=fields=>fetch(`${base}/oauth/local`,{method:'POST',redirect:'manual',headers:{cookie},body:new URLSearchParams({flow,...fields})});
    assert.equal((await submit({user:'ada',password:PASSWORD,invite:'WRONG'})).status,400);
    const done=await submit({user:'ada',password:PASSWORD,invite});assert.equal(done.status,302);
    const code=new URL(done.headers.get('location')).searchParams.get('code');
    const token=body=>fetch(`${base}/token`,{method:'POST',body:new URLSearchParams({client_id:client.client_id,...body})});
    const tokens=await (await token({grant_type:'authorization_code',code,redirect_uri:redirect,code_verifier:verifier})).json();
    const ping=()=>fetch(`${base}/mcp`,{method:'POST',headers:{authorization:`Bearer ${tokens.access_token}`},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})});
    assert.equal((await ping()).status,200);
    accounts.remove('ada');
    assert.equal((await ping()).status,401);
    assert.equal((await token({grant_type:'refresh_token',refresh_token:tokens.refresh_token})).status,400);
  }finally{await app.close();delete process.env.MIZAN_ADMIN_PASSWORD;}
});
test('passwords are checked and repeated failures lock the account',async()=>{
  const accounts=new LocalAccounts(tmp());
  await assert.rejects(accounts.create('ada','short'),/password_needs_12/);
  await accounts.create('ada',PASSWORD);
  for(let i=0;i<8;i++)assert.equal(await accounts.verify('ada','nope'),false);
  assert.equal(await accounts.verify('ada',PASSWORD),false);
});
test('undo survives a new engine and shell deny rules win',async()=>{
  process.env.MIZAN_STATE_DIR=tmp();
  const policy=validatePolicy({roots:[tmp()],fs:{allowWrite:true},shell:{enabled:true,allowCommands:['git *','echo'],denyCommands:['git push'],denyArgs:['--exec*']}});
  const call=async(engine,n,a)=>(await engine.call(n,a)).content[0].text;
  await call(new ToolEngine(policy,null),'mizan_write',{path:'a.txt',content:'x'});
  assert.match(await call(new ToolEngine(policy,null),'mizan_undo',{}),/"undone": true/);
  assert.equal(fs.existsSync(path.join(policy.roots[0],'a.txt')),false);
  const engine=new ToolEngine(policy,null);
  assert.match(await call(engine,'mizan_shell',{argv:['git','push']}),/command_denied/);
  assert.match(await call(engine,'mizan_shell',{argv:['echo','--exec=x']}),/argument_denied/);
});
