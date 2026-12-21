import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {AuditLog} from '../src/audit.js';
import {sha256} from '../src/paths.js';

const text=result=>result.content?.[0]?.text||'';

test('transfer copies only allowlisted regular files and uses destination hash guards',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-transfer-')),root=path.join(tmp,'workspace'),source=path.join(tmp,'uploads');fs.mkdirSync(root);fs.mkdirSync(source);t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true,maxWriteBytes:1024},transfer:{sources:[source]}}),engine=new ToolEngine(policy,new AuditLog(path.join(tmp,'audit.jsonl'),{failClosed:true}));
 fs.writeFileSync(path.join(source,'upload.txt'),'first payload');const sources=JSON.parse(text(await engine.call('mizan_transfer_file',{action:'sources'})));assert.deepEqual(sources.sources.map(x=>x.path),[source]);
 const copied=await engine.call('mizan_transfer_file',{source_path:path.join(source,'upload.txt'),dest_path:'incoming/upload.txt',mkdirp:true});assert.equal(JSON.parse(text(copied)).copied,true);assert.equal(fs.readFileSync(path.join(root,'incoming/upload.txt'),'utf8'),'first payload');
 const noClobber=await engine.call('mizan_transfer_file',{source_path:path.join(source,'upload.txt'),dest_path:'incoming/upload.txt'});assert.equal(noClobber.isError,true);assert.match(text(noClobber),/destination_exists/);
 fs.writeFileSync(path.join(source,'upload.txt'),'second payload');const prior=fs.readFileSync(path.join(root,'incoming/upload.txt'));const replaced=await engine.call('mizan_transfer_file',{source_path:path.join(source,'upload.txt'),dest_path:'incoming/upload.txt',overwrite:true,if_hash:sha256(prior)});assert.equal(JSON.parse(text(replaced)).overwrote,true);assert.equal(fs.readFileSync(path.join(root,'incoming/upload.txt'),'utf8'),'second payload');
 const stale=await engine.call('mizan_transfer_file',{source_path:path.join(source,'upload.txt'),dest_path:'incoming/upload.txt',overwrite:true,if_hash:'0'.repeat(64)});assert.equal(stale.isError,true);assert.match(text(stale),/hash_precondition/);
 const foreign=await engine.call('mizan_transfer_file',{source_path:path.join(tmp,'outside.txt'),dest_path:'outside.txt'});assert.equal(foreign.isError,true);assert.match(text(foreign),/source_not_allowlisted/);
});

test('transfer rejects symlinks, hardlinks, oversized inputs and unsafe source configuration',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-transfer-safe-')),root=path.join(tmp,'workspace'),source=path.join(tmp,'uploads'),outside=path.join(tmp,'outside.txt');fs.mkdirSync(root);fs.mkdirSync(source);fs.writeFileSync(outside,'outside');fs.writeFileSync(path.join(source,'large.txt'),'x'.repeat(40));fs.symlinkSync(outside,path.join(source,'link.txt'));fs.linkSync(outside,path.join(source,'hardlink.txt'));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true,maxWriteBytes:32},transfer:{sources:[source]}}),engine=new ToolEngine(policy,new AuditLog(path.join(tmp,'audit.jsonl'),{failClosed:true}));
 for(const name of ['link.txt','hardlink.txt','large.txt']){const result=await engine.call('mizan_transfer_file',{source_path:path.join(source,name),dest_path:`${name}.copy`});assert.equal(result.isError,true);}
 assert.equal(engine.definitions().some(x=>x.name==='mizan_transfer_file'),true);
 const noSource=new ToolEngine(validatePolicy({roots:[root]}),new AuditLog(path.join(tmp,'audit2.jsonl'),{failClosed:true}));assert.equal(noSource.definitions().some(x=>x.name==='mizan_transfer_file'),false);
 assert.throws(()=>validatePolicy({roots:[root],transfer:{sources:[root]}}),/overlap a workspace root/);
});
