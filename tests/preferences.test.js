import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {AuditLog} from '../src/audit.js';

const text=result=>result.content?.[0]?.text||'';

test('per-account tool toggles persist, never override operator policy, and management tools stay on',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-tool-preferences-')),root=path.join(tmp,'root'),state=path.join(tmp,'state');fs.mkdirSync(root);const previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=state;t.after(()=>{fs.rmSync(tmp,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});
 const policy=validatePolicy({profile:'balanced',roots:[root],network:{enabled:false},tools:{disabled:['mizan_fetch']}}),audit=new AuditLog(path.join(tmp,'audit.jsonl'),{failClosed:true});const alice=new ToolEngine(policy,audit,{owner:'github:alice'});
 assert.ok(alice.definitions().some(x=>x.name==='mizan_list_all_tools'));assert.ok(alice.definitions().some(x=>x.name==='mizan_manage_tool'));
 const disable=await alice.call('mizan_manage_tool',{tool:'mizan_read',enabled:false});assert.equal(JSON.parse(text(disable)).enabled,false);assert.equal(alice.definitions().some(x=>x.name==='mizan_read'),false);assert.equal((await alice.call('mizan_read',{path:'not-here'})).isError,true);
 const blocked=await alice.call('mizan_manage_tool',{tool:'mizan_fetch',enabled:true});assert.equal(blocked.isError,true);assert.match(text(blocked),/disabled_by_operator_policy/);
 for(const name of ['mizan_status','mizan_manage_tool','mizan_list_all_tools']){const result=await alice.call('mizan_manage_tool',{tool:name,enabled:false});assert.equal(result.isError,true);assert.match(text(result),/tool_always_on/);}
 const reloaded=new ToolEngine(policy,audit,{owner:'github:alice'});assert.equal(reloaded.definitions().some(x=>x.name==='mizan_read'),false);const another=new ToolEngine(policy,audit,{owner:'github:bob'});assert.equal(another.definitions().some(x=>x.name==='mizan_read'),true);
 const states=JSON.parse(text(await reloaded.call('mizan_list_all_tools'))).tools;assert.equal(states.find(x=>x.name==='mizan_read').status,'disabled_by_user');assert.equal(states.find(x=>x.name==='mizan_fetch').status,'disabled_by_operator');
 const enable=await reloaded.call('mizan_manage_tool',{tool:'mizan_read',enabled:true});assert.equal(JSON.parse(text(enable)).enabled,true);assert.equal(reloaded.definitions().some(x=>x.name==='mizan_read'),true);
});
