// AI-assisted tests (Claude). See CREDITS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {AuditLog,verifyAudit} from '../src/audit.js';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mizan-batch-'));
function engine(extra={}){process.env.MIZAN_STATE_DIR=tmp();return new ToolEngine(validatePolicy({roots:[tmp()],fs:{allowWrite:true},...extra}),null);}
const call=async(e,name,args={})=>(await e.call(name,args)).content[0].text;

test('background jobs can be read and are killed on dispose',async()=>{
  const e=engine({shell:{enabled:true,allowCommands:['sleep','echo']}});
  const quick=JSON.parse(await call(e,'mizan_shell',{argv:['echo','hi'],background:true}));
  await new Promise(r=>setTimeout(r,300));
  assert.match(await call(e,'mizan_jobs',{action:'get',job_id:quick.job_id}),/hi/);
  const slow=JSON.parse(await call(e,'mizan_shell',{argv:['sleep','30'],background:true}));
  const job=e.jobs.get(slow.job_id);e.dispose();assert.equal(job.status,'killed');
});
test('per-minute limit and bounded undo',async()=>{
  const e=engine({tools:{perMinute:{mizan_list:1}}});
  assert.doesNotMatch(await call(e,'mizan_list'),/DENIED/);
  assert.match(await call(e,'mizan_list'),/tool_rate_limited/);
  for(let i=0;i<60;i++)await call(e,'mizan_write',{path:`f${i}`,content:'x'});
  assert.equal(e.undo.length,50);
});
test('a full audit log rotates into a new verifiable chain',()=>{
  const dir=tmp(),file=path.join(dir,'a.jsonl'),log=new AuditLog(file,{maxBytes:700});
  for(let i=0;i<12;i++)log.write({type:'x'});
  const files=fs.readdirSync(dir);assert.ok(files.length>1);
  for(const name of files)assert.equal(verifyAudit(fs.readFileSync(path.join(dir,name),'utf8')).ok,true,name);
});
test('policy set validates before saving',()=>{
  const root=tmp(),config=path.join(tmp(),'config.json');fs.writeFileSync(config,JSON.stringify({roots:[root]}));
  const run=(...a)=>spawnSync(process.execPath,[path.resolve('src/cli.js'),'policy','set',...a],{env:{...process.env,MIZAN_CONFIG:config},encoding:'utf8'});
  assert.equal(run('fs.allowWrite','true').status,0);
  assert.equal(run('fs.allowWrite','"yes"').status,2);
  assert.equal(JSON.parse(fs.readFileSync(config,'utf8')).fs.allowWrite,true);
});
test('startup drops grants for delisted logins and the policy lock blocks console saves',async()=>{
  const {startHttpServer}=await import('../src/http.js');const {StateStore}=await import('../src/state.js');
  process.env.MIZAN_STATE_DIR=tmp();process.env.MIZAN_ADMIN_PASSWORD='correct-horse-battery';
  const store=new StateStore();for(const login of ['alice','mallory'])store.addGrant({access:`a-${login}`,refresh:`r-${login}`,sub:`github:${login}`,login,session:login,clientId:'c'});
  const policy=validatePolicy({roots:[tmp()],oauth:{allowedLogins:['Alice']},admin:{lockPolicy:true}});
  const app=await startHttpServer(policy,{port:0});await new Promise(r=>app.server.once('listening',r));
  try{
    assert.deepEqual(app.state.state.grants.map(g=>g.login),['alice']);
    const base=`http://127.0.0.1:${app.server.address().port}`;
    const login=await fetch(`${base}/admin/login`,{method:'POST',redirect:'manual',body:new URLSearchParams({password:'correct-horse-battery'})});
    const cookie=login.headers.get('set-cookie').split(';')[0];
    const page=await (await fetch(`${base}/admin`,{headers:{cookie}})).text(),csrf=JSON.parse(page.match(/const csrf=("[^"]+")/)[1]);
    const saved=await fetch(`${base}/admin/api/policy`,{method:'PUT',headers:{cookie,'x-csrf-token':csrf},body:'{}'});
    assert.equal(saved.status,423);
  }finally{await app.close();delete process.env.MIZAN_ADMIN_PASSWORD;}
});
