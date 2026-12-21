import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {WorkspaceStore} from '../src/workspace-store.js';

test('workspace registry is owner-scoped, adoption never overwrites, and environment rotation preserves old files',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-workspace-store-')),store=new WorkspaceStore(tmp);try{
  const first=store.open('github:alice:grant-a:session-a','github:alice'),second=store.open('github:alice:grant-b:session-b','github:alice');fs.writeFileSync(path.join(first.root,'source.txt'),'from prior session');fs.writeFileSync(path.join(first.root,'conflict.txt'),'old value');fs.writeFileSync(path.join(first.root,'.env'),'hidden secret');const outside=path.join(tmp,'outside.txt');fs.writeFileSync(outside,'outside');fs.symlinkSync(outside,path.join(first.root,'link.txt'));
  fs.writeFileSync(path.join(second.root,'conflict.txt'),'keep this');const list=store.list('github:alice',second.id);assert.equal(list.length,2);assert.equal(list.find(x=>x.workspace_id===first.id).current,false);assert.deepEqual(store.list('github:bob'),[]);
  const adopted=store.adopt('github:alice:grant-b:session-b','github:alice',first.id);assert.equal(adopted.files,1);assert.equal(adopted.skipped>=2,true);assert.equal(fs.readFileSync(path.join(second.root,'source.txt'),'utf8'),'from prior session');assert.equal(fs.readFileSync(path.join(second.root,'conflict.txt'),'utf8'),'keep this');assert.equal(fs.existsSync(path.join(second.root,'.env')),false);assert.equal(fs.existsSync(path.join(second.root,'link.txt')),false);
  assert.throws(()=>store.adopt('github:bob:session','github:bob',first.id),/not_found_or_not_owned/);
  const rotated=store.rotate('github:alice:grant-b:session-b','github:alice',{label:'clean',carryFiles:true});assert.equal(rotated.files>=2,true);assert.notEqual(rotated.root,second.root);assert.equal(fs.readFileSync(path.join(rotated.root,'source.txt'),'utf8'),'from prior session');assert.equal(fs.existsSync(path.join(second.root,'source.txt')),true);
  const clean=store.rotate('github:alice:grant-b:session-b','github:alice',{label:'empty'});assert.equal(clean.files,0);assert.equal(fs.existsSync(path.join(clean.root,'source.txt')),false);assert.equal(fs.existsSync(path.join(rotated.root,'source.txt')),true);
  const reopened=store.open('github:alice:grant-b:session-b','github:alice');assert.equal(reopened.root,clean.root);assert.equal(reopened.record.current,clean.root.split(path.sep).at(-1));
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
