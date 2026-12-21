import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {ToolEngine} from '../src/tools.js';
import {validatePolicy} from '../src/policy.js';

function fixture(t,{owner='github:alice',write=true}={}){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-backup-')),root=path.join(base,'workspace'),state=path.join(base,'state');fs.mkdirSync(root);fs.mkdirSync(state);const previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=state;t.after(()=>{fs.rmSync(base,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:write}});return{root,state,engine:new ToolEngine(policy,null,{owner})};
}
const decoded=result=>JSON.parse(result.content[0].text);

test('backup creates owner-scoped signed snapshots excluding sensitive files and links',async t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.root,'src'));fs.writeFileSync(path.join(f.root,'src','app.txt'),'source');fs.writeFileSync(path.join(f.root,'.env'),'TOKEN=should-not-copy');fs.mkdirSync(path.join(f.root,'.mizan-trash'));fs.writeFileSync(path.join(f.root,'.mizan-trash','secret'),'trash');fs.symlinkSync(path.join(f.root,'src','app.txt'),path.join(f.root,'linked.txt'));fs.writeFileSync(path.join(f.root,'hard-a.txt'),'hardlink');fs.linkSync(path.join(f.root,'hard-a.txt'),path.join(f.root,'hard-b.txt'));
 const created=decoded(await f.engine.call('mizan_workspace_backup',{action:'create'}));assert.equal(created.files,1);assert.equal(created.verified,true);
 const verified=decoded(await f.engine.call('mizan_workspace_backup',{action:'verify',backup_id:created.backup_id}));assert.equal(verified.verified,true);
 const listed=decoded(await f.engine.call('mizan_workspace_backup',{action:'list'}));assert.equal(listed.backups.length,1);assert.equal(listed.backups[0].manifest_valid,true);assert.equal(listed.backups[0].content_checked,false);
 const other=new ToolEngine(f.engine.policy,null,{owner:'github:bob'});assert.deepEqual(decoded(await other.call('mizan_workspace_backup',{action:'list'})).backups,[]);
});

test('backup state cannot overlap a workspace root',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-backup-overlap-')),root=path.join(base,'workspace');fs.mkdirSync(root);const previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=path.join(root,'.state');t.after(()=>{fs.rmSync(base,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});const engine=new ToolEngine(validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true}}),null,{owner:'owner'});const result=await engine.call('mizan_workspace_backup',{action:'create'});assert.equal(result.isError,true);assert.match(result.content[0].text,/backup_state_must_not_overlap_workspace/);
});

test('restore previews first, verifies integrity, never overwrites and restores only missing files',async t=>{
 const f=fixture(t);fs.mkdirSync(path.join(f.root,'docs'));fs.writeFileSync(path.join(f.root,'docs','one.txt'),'one');fs.writeFileSync(path.join(f.root,'docs','two.txt'),'two');
 const created=decoded(await f.engine.call('mizan_workspace_backup',{action:'create'}));fs.rmSync(path.join(f.root,'docs'),{recursive:true});fs.mkdirSync(path.join(f.root,'docs'));fs.writeFileSync(path.join(f.root,'docs','one.txt'),'newer');
 const preview=decoded(await f.engine.call('mizan_workspace_restore',{backup_id:created.backup_id}));assert.equal(preview.preview,true);assert.equal(preview.conflicts,1);assert.equal(preview.restoreable,1);
 const restored=decoded(await f.engine.call('mizan_workspace_restore',{backup_id:created.backup_id,confirm:true}));assert.equal(restored.restored,1);assert.equal(fs.readFileSync(path.join(f.root,'docs','one.txt'),'utf8'),'newer');assert.equal(fs.readFileSync(path.join(f.root,'docs','two.txt'),'utf8'),'two');
});

test('backup content tampering is detected and restore is unavailable without write policy',async t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.root,'a.txt'),'alpha');const created=decoded(await f.engine.call('mizan_workspace_backup',{action:'create'}));const ownerHash=crypto.createHash('sha256').update('github:alice').digest('hex').slice(0,32);const object=path.join(f.state,'backups',ownerHash,created.backup_id,'data','000000.bin');fs.writeFileSync(object,'tampered');
 const verify=await f.engine.call('mizan_workspace_backup',{action:'verify',backup_id:created.backup_id});assert.equal(verify.isError,true);assert.match(verify.content[0].text,/hash_mismatch/);
 const ro=fixture(t,{owner:'readonly',write:false});assert.equal(ro.engine.definitions().some(x=>x.name==='mizan_workspace_restore'),false);assert.equal((await ro.engine.call('mizan_workspace_restore',{backup_id:created.backup_id})).isError,true);
});

test('backup creation is denied in read-only mode and refuses malformed IDs',async t=>{
 const f=fixture(t,{write:false});assert.equal((await f.engine.call('mizan_workspace_backup',{action:'create'})).isError,true);assert.equal((await f.engine.call('mizan_workspace_backup',{action:'verify',backup_id:'bad'})).isError,true);
});
