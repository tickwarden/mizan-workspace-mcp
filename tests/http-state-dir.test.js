import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {startHttpServer} from '../src/http.js';

test('HTTP runtime resolves MIZAN_STATE_DIR at server startup, not module import',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-dynamic-state-')),root=path.join(tmp,'root'),state=path.join(tmp,'state');fs.mkdirSync(root);
 const old={state:process.env.MIZAN_STATE_DIR,password:process.env.MIZAN_ADMIN_PASSWORD,config:process.env.MIZAN_CONFIG};
 process.env.MIZAN_STATE_DIR=state;process.env.MIZAN_ADMIN_PASSWORD='test-only-password';delete process.env.MIZAN_CONFIG;
 const runtime=await startHttpServer(validatePolicy({profile:'balanced',roots:[root]}),{host:'127.0.0.1',port:0,admin:true,oauth:false});await once(runtime.server,'listening');
 t.after(async()=>{await runtime.close();fs.rmSync(tmp,{recursive:true,force:true});for(const[k,v]of Object.entries(old)){const key={state:'MIZAN_STATE_DIR',password:'MIZAN_ADMIN_PASSWORD',config:'MIZAN_CONFIG'}[k];if(v===undefined)delete process.env[key];else process.env[key]=v;}});
 assert.equal(runtime.audit.file,path.join(state,'audit.jsonl'));assert.equal(fs.existsSync(runtime.audit.file),true);
});
