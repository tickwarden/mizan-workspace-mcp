// AI-assisted tests (Claude). See CREDITS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';

function setup(extra={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-deny-'));
  process.env.MIZAN_STATE_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-state-'));
  fs.mkdirSync(path.join(root,'proj/private'),{recursive:true});
  fs.writeFileSync(path.join(root,'proj/private/k.txt'),'NEEDLE');
  fs.writeFileSync(path.join(root,'top.secret'),'NEEDLE');
  const policy=validatePolicy({roots:[root],fs:{allowWrite:true,denyRead:['proj/private/','**/*.secret'],denyWrite:['proj/private/**']},...extra});
  return new ToolEngine(policy,null);
}
const text=async(engine,name,args)=>(await engine.call(name,args)).content[0].text;

test('deny rules cover subtrees and root-level **/ matches',async()=>{
  const e=setup();
  assert.doesNotMatch(await text(e,'mizan_search',{pattern:'NEEDLE'}),/k\.txt|top\.secret/);
  assert.match(await text(e,'mizan_read',{path:'top.secret'}),/DENIED/);
  assert.match(await text(e,'mizan_write',{path:'proj/private/new.txt',content:'x'}),/denied_write_path/);
});
test('directories holding denied files cannot be moved or trashed',async()=>{
  const e=setup();
  assert.match(await text(e,'mizan_move',{from:'proj',to:'moved'}),/denied_descendant/);
  assert.match(await text(e,'mizan_trash',{path:'proj'}),/denied_descendant/);
});
test('the trash area is not directly addressable',async()=>{
  const e=setup();
  assert.match(await text(e,'mizan_write',{path:'.mizan-trash/index.jsonl',content:'junk',mkdirp:true}),/protected_path/);
});
test('tools.limits caps calls and annotations are published',async()=>{
  const e=setup({tools:{limits:{mizan_list:1}}});
  assert.doesNotMatch(await text(e,'mizan_list',{}),/DENIED/);
  assert.match(await text(e,'mizan_list',{}),/tool_call_limit_reached/);
  assert.equal(e.definitions().find(t=>t.name==='mizan_read').annotations.readOnlyHint,true);
});
