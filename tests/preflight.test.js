import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ToolEngine,toolDefinitions} from '../src/tools.js';
import {validatePolicy} from '../src/policy.js';

function engine(t,{shell=false,commands=[]}={}){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-preflight-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return new ToolEngine(validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true},shell:{enabled:shell,allowCommands:commands}}),{write:event=>events.push(event),checkpoint:()=>({head:null})});}
let events=[];

test('every tool call is schema-validated before handler execution',async t=>{events=[];const e=engine(t),file=path.join(e.policy.roots[0],'should-not-exist');const bad=await e.call('mizan_write',{path:file,content:4,extra:true});assert.equal(bad.isError,true);assert.equal(fs.existsSync(file),false);assert.equal(events.some(x=>x.type==='tool_preflight'&&x.ok===false),true);const good=await e.call('mizan_status');assert.equal(good.isError,undefined);});

test('schemas cover required, enum, nested object, array and size constraints',async t=>{const e=engine(t);const cases=[['mizan_move',{from:'a'}],['mizan_search',{pattern:'x',max_results:501}],['mizan_memory',{action:'invalid'}],['mizan_edit',{edits:[{path:'x',old_str:'a',new_str:'b',oops:true}]}],['mizan_ask',{options:['only-one']}]];for(const[name,args]of cases){const result=await e.call(name,args);assert.equal(result.isError,true,`${name} should reject invalid arguments`);}});

test('shell executable and arguments are checked against allowlist before spawn',async t=>{events=[];const e=engine(t,{shell:true,commands:['printf safe']});const denied=await e.call('mizan_shell',{argv:['node','-e','process.exit(0)']});assert.equal(denied.isError,true);assert.match(denied.content[0].text,/command_prefix_not_allowlisted/);assert.equal(events.at(-2)?.type,'tool_preflight');assert.equal(events.at(-2)?.ok,false);});

test('unknown, disabled and policy-unavailable tools are rejected centrally',async t=>{const e=engine(t);assert.equal((await e.call('mizan_no_such_tool')).isError,true);assert.equal((await e.call('mizan_shell',{argv:['echo','x']})).isError,true);});

test('all tool definitions provide bounded closed object schemas',()=>{for(const tool of toolDefinitions()){assert.equal(tool.inputSchema.type,'object',tool.name);assert.equal(tool.inputSchema.additionalProperties,false,tool.name);}});
