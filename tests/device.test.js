// AI-written test (Claude). See CREDITS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {LocalAccounts} from '../src/accounts.js';
import {startHttpServer} from '../src/http.js';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mizan-dev-'));

test('device flow: pending, approval, then a working token',async t=>{
  process.env.MIZAN_STATE_DIR=tmp();process.env.MIZAN_ADMIN_PASSWORD='admin-password-for-test';
  await new LocalAccounts().create('ada','long-enough-pass-42');
  const app=await startHttpServer(validatePolicy({roots:[tmp()],oauth:{localAccounts:true}}),{port:0});await once(app.server,'listening');
  t.after(async()=>{await app.close();delete process.env.MIZAN_ADMIN_PASSWORD;});
  const base=`http://127.0.0.1:${app.server.address().port}`,grant='urn:ietf:params:oauth:grant-type:device_code';
  const form=(route,fields)=>fetch(base+route,{method:'POST',body:new URLSearchParams(fields)});
  const client=await (await fetch(`${base}/register`,{method:'POST',body:JSON.stringify({grant_types:[grant]})})).json();
  const start=await (await form('/device_authorization',{client_id:client.client_id})).json();
  const poll={grant_type:grant,client_id:client.client_id,device_code:start.device_code};
  assert.equal((await (await form('/token',poll)).json()).error,'authorization_pending');
  assert.equal((await form('/device',{user_code:start.user_code,user:'ada',password:'long-enough-pass-42'})).status,200);
  const tokens=await (await form('/token',poll)).json();
  const ping=await fetch(`${base}/mcp`,{method:'POST',headers:{authorization:`Bearer ${tokens.access_token}`},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})});
  assert.equal(ping.status,200);
});
