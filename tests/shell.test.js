import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';

test('opt-in shell uses literal argv and exact command prefixes without a shell interpreter',async t=>{const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-shell-'));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));const root=path.join(tmp,'root');fs.mkdirSync(root);const p=validatePolicy({profile:'balanced',roots:[root],shell:{enabled:true,allowCommands:['node --version'],timeoutMs:3000,maxOutputBytes:512}});const engine=new ToolEngine(p,null);const ok=await engine.call('mizan_shell',{argv:['node','--version']});assert.equal(ok.isError,undefined);const detail=JSON.parse(ok.content[0].text);assert.equal(detail.exit_code,0);assert.match(detail.stdout,/^v\d+/);const denied=await engine.call('mizan_shell',{argv:['node','-e','process.exit(0)']});assert.equal(denied.isError,true);assert.match(denied.content[0].text,/command_prefix_not_allowlisted/);});
