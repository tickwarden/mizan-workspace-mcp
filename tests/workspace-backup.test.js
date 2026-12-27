import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {ToolEngine} from '../src/tools.js';
import {WorkspaceBackups} from '../src/backup.js';
import {validatePolicy} from '../src/policy.js';

const hash=text=>crypto.createHash('sha256').update(text).digest('hex'),ownerDirOf=(state,owner)=>path.join(state,'backups',hash(owner).slice(0,32));
function fixture(t,{owner='github:alice',write=true}={}){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-backup-')),root=path.join(base,'workspace'),state=path.join(base,'state');fs.mkdirSync(root);fs.mkdirSync(state);
 const previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=state;t.after(()=>{fs.rmSync(base,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});
 const engine=new ToolEngine(validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:write}}),null,{owner});
 const put=(name,text,mode)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);if(mode)fs.chmodSync(file,mode);},get=name=>fs.readFileSync(path.join(root,name),'utf8');
 const raw=(args,tool='mizan_workspace_backup')=>engine.call(tool,args),ok=async(args,tool)=>{const result=await raw(args,tool);assert.equal(result.isError,undefined,result.content[0].text);return JSON.parse(result.content[0].text);},fails=async(args,pattern,tool)=>{const result=await raw(args,tool);assert.equal(result.isError,true);assert.match(result.content[0].text,pattern);};
 return{base,root,state,owner,engine,put,get,ok,fails,restore:args=>ok(args,'mizan_workspace_restore'),ownerDir:ownerDirOf(state,owner)};
}

test('a round trip restores regular files and keeps unsafe hardlinks and sensitive paths out',async t=>{
 const f=fixture(t);f.put('src/app.txt','source');f.put('run.sh','#!/bin/sh\n',0o755);f.put('.env','A=1');f.put('.mizan-trash/old','trash');f.put('hard-a.txt','hard');fs.linkSync(path.join(f.root,'hard-a.txt'),path.join(f.root,'hard-b.txt'));fs.mkdirSync(path.join(f.root,'empty'));fs.symlinkSync('src/app.txt',path.join(f.root,'link'));
 const created=await f.ok({action:'create'});assert.equal(created.files,3);assert.equal(created.links,1);assert.equal(created.folders,2);assert.ok(created.skipped.some(x=>x.path==='hard-a.txt'&&/hard-linked/.test(x.reason)));assert.ok(created.skipped.some(x=>x.path==='hard-b.txt'&&/hard-linked/.test(x.reason)));
 for(const name of fs.readdirSync(f.root))fs.rmSync(path.join(f.root,name),{recursive:true});
 const restored=await f.restore({backup_id:created.backup_id,confirm:true});assert.equal(restored.restored,2);assert.ok(restored.blocked.some(x=>x.path==='.env'));
 assert.equal(f.get('src/app.txt'),'source');assert.equal(fs.existsSync(path.join(f.root,'.env')),false);assert.equal(fs.existsSync(path.join(f.root,'hard-a.txt')),false);assert.equal(fs.existsSync(path.join(f.root,'hard-b.txt')),false);assert.equal(fs.statSync(path.join(f.root,'run.sh')).mode&0o777,0o755);assert.equal(fs.statSync(path.join(f.root,'empty')).isDirectory(),true);assert.equal(fs.readlinkSync(path.join(f.root,'link')),'src/app.txt');assert.equal(fs.existsSync(path.join(f.root,'.mizan-trash')),false);
});

test('restore previews first, then repairs damaged files and keeps the replaced versions',async t=>{
 const f=fixture(t);f.put('one.txt','one');f.put('two.txt','two');const {backup_id}=await f.ok({action:'create'});f.put('one.txt','broken');fs.rmSync(path.join(f.root,'two.txt'));f.put('new.txt','added later');
 const preview=await f.restore({backup_id});assert.equal(preview.preview,true);assert.equal(preview.missing,1);assert.deepEqual(preview.changed_paths,['one.txt']);assert.equal(f.get('one.txt'),'broken');
 const partial=await f.restore({backup_id,confirm:true,only_missing:true});assert.equal(partial.restored,1);assert.equal(partial.replaced,0);assert.equal(partial.kept_changed,1);assert.equal(f.get('one.txt'),'broken');
 const full=await f.restore({backup_id,confirm:true});assert.equal(full.replaced,1);assert.equal(f.get('one.txt'),'one');assert.equal(f.get('new.txt'),'added later');
 await f.restore({backup_id:full.previous_versions_backup_id,confirm:true});assert.equal(f.get('one.txt'),'broken');
});

test('old backups make room, can be deleted, and share unchanged contents',async t=>{
 const f=fixture(t),big='x'.repeat(100_000);f.put('big.txt',big);const first=await f.ok({action:'create'});
 for(let i=0;i<15;i++){f.put('n.txt',String(i));await f.ok({action:'create'});}
 assert.equal((await f.ok({action:'list'})).backups.length,16);assert.equal(fs.readdirSync(path.join(f.ownerDir,'objects')).filter(x=>x===hash(big)).length,1);
 f.put('n.txt','last');const next=await f.ok({action:'create'});assert.deepEqual(next.removed_oldest,[first.backup_id]);
 await f.fails({action:'verify',backup_id:first.backup_id},/backup_not_found/);
 assert.equal((await f.ok({action:'delete',backup_id:next.backup_id})).remaining,15);await f.fails({action:'delete',backup_id:next.backup_id},/backup_not_found/);
});

test('large files work, dependency folders are named as skipped, and limits explain themselves',async t=>{
 const f=fixture(t);f.put('large.bin',Buffer.alloc(9*1024*1024,7));f.put('node_modules/a/index.js','x');const created=await f.ok({action:'create'});assert.equal(created.bytes,9*1024*1024);assert.equal(created.skipped.some(x=>x.path==='node_modules'&&/include_dependencies/.test(x.reason)),true);
 assert.equal((await f.ok({action:'create',include_dependencies:true})).files,created.files+1);
 const small=new WorkspaceBackups(f.state,'limits',[f.root],{bytes:1024});await assert.rejects(small.create(f.engine.policy),/backup_too_large: the workspace holds 9\.0 MB/);
});

test('damage is reported by name and never restored; other accounts see nothing',async t=>{
 const f=fixture(t);f.put('a.txt','alpha');const {backup_id}=await f.ok({action:'create'});assert.equal((await f.ok({action:'verify',backup_id})).verified,true);
 fs.writeFileSync(path.join(f.ownerDir,'objects',hash('alpha')),'tampered');fs.rmSync(path.join(f.root,'a.txt'));
 await f.fails({action:'verify',backup_id},/hash_mismatch.*a\.txt/);await f.fails({backup_id,confirm:true},/hash_mismatch/,'mizan_workspace_restore');assert.equal(fs.existsSync(path.join(f.root,'a.txt')),false);
 const manifest=path.join(f.ownerDir,backup_id,'manifest.json');fs.writeFileSync(manifest,fs.readFileSync(manifest,'utf8').replace('a.txt','b.txt'));await f.fails({action:'verify',backup_id},/signature_invalid/);
 const other=new ToolEngine(f.engine.policy,null,{owner:'github:bob'});assert.deepEqual(JSON.parse((await other.call('mizan_workspace_backup',{action:'list'})).content[0].text).backups,[]);
});

test('a damaged stored content is replaced by the next backup of the same file',async t=>{
 const f=fixture(t);f.put('a.txt','alpha');await f.ok({action:'create'});fs.writeFileSync(path.join(f.ownerDir,'objects',hash('alpha')),'tampered');const {backup_id}=await f.ok({action:'create'});assert.equal((await f.ok({action:'verify',backup_id})).verified,true);
});

test('backups written by 0.7.1 can still be listed, verified, restored and deleted',async t=>{
 const f=fixture(t),id='ab'.repeat(16),dir=path.join(f.ownerDir,id);f.put('x','x');await f.ok({action:'create'});
 const manifest={format:1,id,owner_hash:hash(f.owner).slice(0,32),root_hash:hash(f.root),created_at:'2026-01-02T03:04:05.000Z',files:[{path:'old/a.txt',size:5,sha256:hash('alpha'),object:'000000.bin'}],bytes:5};
 fs.mkdirSync(path.join(dir,'data'),{recursive:true});fs.writeFileSync(path.join(dir,'data','000000.bin'),'alpha');fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest));fs.writeFileSync(path.join(dir,'manifest.mac'),crypto.createHmac('sha256',fs.readFileSync(path.join(f.ownerDir,'.signing-key'))).update(JSON.stringify(manifest)).digest('hex')+'\n');
 assert.equal((await f.ok({action:'list'})).backups.find(x=>x.backup_id===id).manifest_valid,true);assert.equal((await f.ok({action:'verify',backup_id:id})).verified,true);
 await f.restore({backup_id:id,confirm:true});assert.equal(f.get('old/a.txt'),'alpha');await f.ok({action:'delete',backup_id:id});assert.equal(fs.existsSync(dir),false);
});

test('a link that replaced a folder does not lead a restore outside the workspace',async t=>{
 const f=fixture(t),outside=path.join(f.base,'outside');fs.mkdirSync(outside);f.put('dir/a.txt','alpha');const {backup_id}=await f.ok({action:'create'});fs.rmSync(path.join(f.root,'dir'),{recursive:true});fs.symlinkSync(outside,path.join(f.root,'dir'));
 const result=await f.restore({backup_id,confirm:true});assert.equal(result.restored,0);assert.equal(result.blocked[0].path,'dir/a.txt');assert.deepEqual(fs.readdirSync(outside),[]);
});

test('an empty workspace, read-only mode, bad IDs and overlapping state are refused',async t=>{
 await fixture(t).fails({action:'create'},/workspace_is_empty/);
 const ro=fixture(t,{write:false});ro.put('a','a');await ro.fails({action:'create'},/write_disabled/);await ro.fails({action:'verify',backup_id:'bad'},/invalid_argument:\$\.backup_id/);assert.equal(ro.engine.definitions().some(x=>x.name==='mizan_workspace_restore'),false);
 const f=fixture(t);f.put('a','a');process.env.MIZAN_STATE_DIR=path.join(f.root,'.state');const engine=new ToolEngine(f.engine.policy,null,{owner:'owner'}),result=await engine.call('mizan_workspace_backup',{action:'create'});assert.match(result.content[0].text,/backup_state_must_not_overlap_workspace/);
});
