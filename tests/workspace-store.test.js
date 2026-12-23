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

test('environments never contain each other, and older ones stay reachable',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-workspace-env-')),store=new WorkspaceStore(tmp),who=['github:alice','github:alice'];try{
  const base=store.open(...who);fs.writeFileSync(path.join(base.root,'a.txt'),'base');
  const copy=store.rotate(...who,{label:'copy',carryFiles:true});assert.equal(copy.files,1);assert.deepEqual(fs.readdirSync(copy.root),['a.txt']);assert.deepEqual(fs.readdirSync(base.root),['a.txt']);
  store.rotate(...who,{label:'empty'});
  assert.deepEqual(store.environments(...who).map(x=>[x.label,x.files,x.current]),[['initial',1,false],['copy',1,false],['empty',0,true]]);
  assert.equal(store.switchTo(...who,'base').root,base.root);assert.equal(store.open(...who).root,base.root);
  assert.throws(()=>store.switchTo(...who,'0123456789abcdef'),/workspace_environment_not_found/);
  // Layout written by 0.7.0: environments nested in the base directory.
  const file=fs.readdirSync(path.join(tmp,'workspace-index')).map(x=>path.join(tmp,'workspace-index',x))[0],row=JSON.parse(fs.readFileSync(file,'utf8')),old='00112233445566ff',oldRoot=path.join(base.root,'envs',old);
  fs.mkdirSync(oldRoot,{recursive:true});fs.writeFileSync(path.join(oldRoot,'legacy.txt'),'legacy');row.environments.push({id:old,label:'legacy',createdAt:new Date().toISOString()});fs.writeFileSync(file,JSON.stringify(row));
  const fromBase=store.rotate(...who,{label:'again',carryFiles:true});assert.equal(fromBase.files,1);assert.equal(fs.existsSync(path.join(fromBase.root,'envs',old)),false);
  assert.equal(fs.readFileSync(path.join(store.switchTo(...who,old).root,'legacy.txt'),'utf8'),'legacy');
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
