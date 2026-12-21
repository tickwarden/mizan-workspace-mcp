import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';

test('file move refuses an existing destination and hostile trash index symlink does not write outside the root',async t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-safety-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));const root=path.join(temp,'root');fs.mkdirSync(root);const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true}});const engine=new ToolEngine(policy,null);fs.writeFileSync(path.join(root,'source.txt'),'source');fs.writeFileSync(path.join(root,'target.txt'),'target');const moved=await engine.call('mizan_move',{from:'source.txt',to:'target.txt'});assert.equal(moved.isError,true);assert.equal(fs.readFileSync(path.join(root,'source.txt'),'utf8'),'source');assert.equal(fs.readFileSync(path.join(root,'target.txt'),'utf8'),'target');
 const trash=path.join(root,'.mizan-trash');fs.mkdirSync(trash);const outside=path.join(temp,'outside.txt');fs.writeFileSync(outside,'do-not-touch');fs.symlinkSync(outside,path.join(trash,'index.jsonl'));const result=await engine.call('mizan_trash',{path:'source.txt'});assert.equal(result.isError,true);assert.equal(fs.readFileSync(path.join(root,'source.txt'),'utf8'),'source');assert.equal(fs.readFileSync(outside,'utf8'),'do-not-touch');
});

test('operator policy rejects stale/typo fields and in-workspace audit destination',t=>{const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-policy-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));const root=path.join(temp,'work');fs.mkdirSync(root);assert.throws(()=>validatePolicy({roots:[root],audit:{file:path.join(root,'audit.jsonl')}}),/outside workspace/);assert.throws(()=>validatePolicy({roots:[root],network:{schemes:['http']}}),/HTTPS only/);assert.throws(()=>validatePolicy({roots:[root],oauth:{githubScopes:['admin:org']}}),/unsupported GitHub OAuth scope/);});
