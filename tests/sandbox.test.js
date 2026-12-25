import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {isolationOf,sandboxAvailable} from '../src/sandbox.js';

const skip=sandboxAvailable()?false:'bubblewrap does not work on this computer';
function fixture(t,{privateHome=false,sandbox='auto'}={}){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-sandbox-')),state=path.join(base,'state'),root=path.join(base,'ws');fs.mkdirSync(state);fs.mkdirSync(root);fs.writeFileSync(path.join(state,'accounts.json'),'SERVER-SECRET');
 const before={state:process.env.MIZAN_STATE_DIR,admin:process.env.MIZAN_ADMIN_PASSWORD};process.env.MIZAN_STATE_DIR=state;process.env.MIZAN_ADMIN_PASSWORD='SERVER-SECRET';
 t.after(()=>{engine.dispose();for(const[key,value]of[['MIZAN_STATE_DIR',before.state],['MIZAN_ADMIN_PASSWORD',before.admin]])if(value===undefined)delete process.env[key];else process.env[key]=value;fs.rmSync(base,{recursive:true,force:true});});
 const engine=new ToolEngine(validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true},shell:{enabled:true,allowCommands:['*'],sandbox}}),null,{owner:`local:${path.basename(base)}`});if(privateHome)engine.workspaceStore={};
 return{base,state,root,engine,sh:async script=>JSON.parse((await engine.call('mizan_shell',{argv:['sh','-c',script]})).content[0].text)};
}
test('the shell cannot see the server state, its environment or its processes',{skip},async t=>{
 const f=fixture(t);
 const read=await f.sh(`cat ${f.state}/accounts.json; cat /proc/*/environ | tr '\\0' '\\n' | grep SERVER; echo x > ${f.state}/new; ls /proc | grep -c '^[0-9]'`);
 assert.doesNotMatch(read.stdout,/SERVER-SECRET/);assert.equal(fs.existsSync(path.join(f.state,'new')),false);assert.ok(Number(read.stdout.trim())<10);
 // Signals the command can send stay inside the sandbox: this very process survives.
 await f.sh('kill -9 -1');assert.equal((await f.sh('echo alive')).stdout,'alive\n');
});
test('the workspace stays writable and exit codes, output and the working folder are unchanged',{skip},async t=>{
 const f=fixture(t),result=await f.sh('pwd; echo done > made.txt; exit 3');assert.equal(result.exit_code,3);assert.equal(result.stdout.trim(),fs.realpathSync(f.root));assert.equal(fs.readFileSync(path.join(f.root,'made.txt'),'utf8'),'done\n');
 const missing=await f.engine.call('mizan_shell',{argv:['no-such-program-here']});assert.equal(missing.isError,true);assert.match(missing.content[0].text,/command_not_found: no-such-program-here/);
});
test('on a shared server each account has its own home and /tmp, which last',{skip},async t=>{
 const a=fixture(t,{privateHome:true});await a.sh('echo mine > "$HOME/note"; echo tmp > /tmp/note');assert.equal((await a.sh('cat "$HOME/note" /tmp/note')).stdout,'mine\ntmp\n');assert.equal(fs.existsSync(path.join(os.homedir(),'note')),false);
 const b=fixture(t,{privateHome:true});assert.equal((await b.sh('cat "$HOME/note" /tmp/note 2>/dev/null; echo end')).stdout,'end\n');
});
test('mizan_stop empties /tmp, keeps it with keep_jobs and finishes when a folder is locked',{skip},async t=>{
 const f=fixture(t,{privateHome:true}),stop=async extra=>JSON.parse((await f.engine.call('mizan_stop',{title:'t',reason:'r',directive:'none',...extra})).content[0].text);
 const left=async()=>(await f.sh('ls /tmp/note /tmp/locked 2>/dev/null; echo end')).stdout;
 await f.sh('echo a > /tmp/note');
 assert.equal((await stop({keep_jobs:true,dry_run:true})).reset_temp,false);
 assert.equal((await stop({keep_jobs:true})).temp_reset,false);assert.equal(await left(),'/tmp/note\nend\n');
 assert.equal((await stop({})).temp_reset,true);assert.equal(await left(),'end\n');
 // Root can remove anything, so the locked folder only shows something for other users.
 if(process.getuid()!==0){
  await f.sh('echo a > /tmp/note; mkdir /tmp/locked; echo x > /tmp/locked/f; chmod 500 /tmp/locked');
  const stopped=await stop({});assert.equal(stopped.action,'stop');assert.equal(stopped.temp_reset,false);assert.doesNotMatch(await left(),/note/);
  await f.sh('chmod 700 /tmp/locked');assert.equal((await stop({})).temp_reset,true);
 }
});
test('killing a background job ends everything it started',{skip},async t=>{
 const f=fixture(t),started=JSON.parse((await f.engine.call('mizan_shell',{argv:['sh','-c','(sleep 1; echo late > late.txt) & sleep 30'],background:true})).content[0].text);await new Promise(done=>setTimeout(done,200));
 await f.engine.call('mizan_jobs',{action:'kill',job_id:started.job_id});await new Promise(done=>setTimeout(done,1300));assert.equal(fs.existsSync(path.join(f.root,'late.txt')),false);
});
test('a job whose program does not exist can be cancelled without hurting the server',async t=>{
 const f=fixture(t,{sandbox:'off'});await f.engine.call('mizan_shell',{argv:['no-such-program-here'],background:true});f.engine.dispose();assert.equal(process.exitCode,undefined);
});
test('sandbox "require" turns the shell off where bubblewrap is missing',{skip:skip?false:'bubblewrap works here'},t=>{
 const f=fixture(t,{sandbox:'require'});assert.equal(isolationOf(f.engine.policy),'unavailable');assert.equal(f.engine.definitions().some(x=>x.name==='mizan_shell'),false);
});
