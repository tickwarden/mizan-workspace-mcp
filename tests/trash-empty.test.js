import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';

test('empty trash previews by default and confirmed cleanup never follows symlinks',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-empty-trash-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const root=path.join(base,'root');fs.mkdirSync(root);const trash=path.join(root,'.mizan-trash');fs.mkdirSync(trash);
 const payload=path.join(trash,'a'.repeat(32));fs.writeFileSync(payload,'trash-bytes');
 const outside=path.join(base,'outside.txt');fs.writeFileSync(outside,'must-survive');fs.symlinkSync(outside,path.join(trash,'b'.repeat(32)));
 fs.writeFileSync(path.join(trash,'index.jsonl'),JSON.stringify({id:'a'.repeat(32),original:'file.txt'})+'\n');
 const engine=new ToolEngine(validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true}}),null);
 const preview=await engine.call('mizan_empty_trash',{});assert.equal(preview.isError,undefined);const data=JSON.parse(preview.content[0].text);assert.equal(data.preview,true);assert.equal(data.items,2);assert.equal(fs.existsSync(payload),true);
 const cleaned=await engine.call('mizan_empty_trash',{root,confirm:true});assert.equal(cleaned.isError,undefined);assert.equal(fs.existsSync(payload),false);assert.equal(fs.existsSync(path.join(trash,'index.jsonl')),false);assert.equal(fs.lstatSync(trash).isDirectory(),true);assert.equal(fs.readFileSync(outside,'utf8'),'must-survive');
});

test('empty trash is unavailable when writes are disabled',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-empty-off-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const engine=new ToolEngine(validatePolicy({roots:[root]}),null);const r=await engine.call('mizan_empty_trash',{confirm:true});assert.equal(r.isError,true);assert.match(r.content[0].text,/write_disabled/);
});
