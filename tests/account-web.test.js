// AI-written tests (Claude). See CREDITS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {LocalAccounts} from '../src/accounts.js';
import {ToolEngine} from '../src/tools.js';
import {startHttpServer} from '../src/http.js';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mizan-web-'));
const PASSWORD='long-enough-pass-42';

test('invite link, portal dashboard, CSRF, tool toggle and account deletion',async t=>{
  process.env.MIZAN_STATE_DIR=tmp();process.env.MIZAN_ADMIN_PASSWORD='admin-password-for-test';
  const accounts=new LocalAccounts(),invite=accounts.invite();
  const app=await startHttpServer(validatePolicy({roots:[tmp()],oauth:{localAccounts:true}}),{port:0});await once(app.server,'listening');
  t.after(async()=>{await app.close();delete process.env.MIZAN_ADMIN_PASSWORD;});
  const base=`http://127.0.0.1:${app.server.address().port}`;
  const jump=await fetch(`${base}/invite/${invite}`,{redirect:'manual'});assert.equal(jump.status,303);
  const post=(route,fields,cookie='')=>fetch(base+route,{method:'POST',redirect:'manual',headers:{origin:base,cookie},body:new URLSearchParams(fields)});
  const created=await post('/account/register',{user:'ada',password:PASSWORD,invite});assert.equal(created.status,303);
  const cookie=created.headers.get('set-cookie').split(';')[0];
  const html=await (await fetch(`${base}/account`,{headers:{cookie}})).text();
  assert.match(html,/\/lc\/[A-Za-z0-9_-]{32}/);
  const csrf=html.match(/name="csrf" value="([^"]+)"/)[1];
  assert.equal((await post('/account/tool',{tool:'mizan_read',enabled:'false',csrf:'wrong'},cookie)).status,403);
  assert.equal((await post('/account/tool',{tool:'mizan_read',enabled:'false',csrf},cookie)).status,303);
  const engine=new ToolEngine(validatePolicy({roots:[tmp()]}),null,{owner:'local:ada'});
  assert.equal(engine.definitions().some(x=>x.name==='mizan_read'),false);
  assert.equal((await post('/account/delete',{confirm:'ada',csrf},cookie)).status,303);
  await assert.rejects(accounts.create('ada',PASSWORD),/username_taken/);
});

test('mizan_operator is visible only to listed operators and needs confirmation',async()=>{
  process.env.MIZAN_STATE_DIR=tmp();
  const accounts=new LocalAccounts();await accounts.create('root',PASSWORD);await accounts.create('bob',PASSWORD);
  const policy=validatePolicy({roots:[tmp()],oauth:{localAccounts:true,operators:['root']}});
  const operator=new ToolEngine(policy,null,{owner:'local:root'}),other=new ToolEngine(policy,null,{owner:'local:bob'});
  const call=async(engine,args)=>(await engine.call('mizan_operator',args)).content[0].text;
  assert.equal(other.definitions().some(x=>x.name==='mizan_operator'),false);
  assert.match(await call(other,{action:'list'}),/operator_only|tool_unavailable/);
  assert.match(await call(operator,{action:'remove',user:'bob'}),/confirm_must_equal_username/);
  assert.match(await call(operator,{action:'remove',user:'bob',confirm:'bob'}),/removed/);
  assert.equal(accounts.version('bob'),null);
});

test('open signup is refused together with the shell',()=>{
  assert.throws(()=>validatePolicy({roots:[tmp()],shell:{enabled:true},oauth:{signup:'open'}}),/cannot be combined/);
});
