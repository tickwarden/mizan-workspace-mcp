import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {AuditLog} from '../src/audit.js';
import {walkWorkspace} from '../src/gitignore.js';

test('search respects nested .gitignore rules and explicit opt-out',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-gitignore-')),root=path.join(tmp,'root');fs.mkdirSync(root);t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'.gitignore'),'*.log\n!keep.log\nbuild/\nsrc/*.tmp\n!src/keep.tmp\n');fs.mkdirSync(path.join(root,'build'));fs.mkdirSync(path.join(root,'src','nested'),{recursive:true});
 for(const name of ['visible.txt','ignored.log','keep.log','build/hidden.txt','src/ok.txt','src/no.tmp','src/keep.tmp','src/nested/hidden.txt'])fs.writeFileSync(path.join(root,name),'needle\n');
 fs.writeFileSync(path.join(root,'src','.gitignore'),'nested/hidden.txt\n');
 const policy=validatePolicy({profile:'balanced',roots:[root]}),engine=new ToolEngine(policy,new AuditLog(path.join(tmp,'audit.jsonl'),{failClosed:true}));
 const normal=await engine.call('mizan_search',{pattern:'needle'});const rows=JSON.parse(normal.content[0].text).matches;const names=rows.map(x=>x.path).sort();assert.deepEqual(names,['keep.log','src/keep.tmp','src/ok.txt','visible.txt']);
 const all=await engine.call('mizan_search',{pattern:'needle',respect_gitignore:false});const allNames=JSON.parse(all.content[0].text).matches.map(x=>x.path);assert.ok(allNames.includes('ignored.log'));assert.ok(allNames.includes('build/hidden.txt'));assert.ok(allNames.includes('src/nested/hidden.txt'));
});

test('gitignore walker supports anchored, recursive and directory-only rules without following symlinks',()=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-ignore-walk-')),root=path.join(tmp,'root');fs.mkdirSync(root);fs.writeFileSync(path.join(root,'.gitignore'),'/root.txt\n**/cache/**\nlogs/\n');fs.mkdirSync(path.join(root,'a','cache'),{recursive:true});fs.mkdirSync(path.join(root,'logs'));for(const file of ['root.txt','a/visible.txt','a/cache/data.txt','logs/app.log']){const dst=path.join(root,file);fs.mkdirSync(path.dirname(dst),{recursive:true});fs.writeFileSync(dst,'x');}const outside=path.join(tmp,'outside');fs.writeFileSync(outside,'secret');fs.symlinkSync(outside,path.join(root,'escape'));try{const scan=walkWorkspace(root,root,100);const rel=scan.items.map(x=>path.relative(root,x).split(path.sep).join('/'));assert.ok(!rel.includes('root.txt'));assert.ok(!rel.includes('a/cache/data.txt'));assert.ok(!rel.includes('logs/app.log'));assert.ok(!rel.includes('escape'));assert.ok(rel.includes('a/visible.txt'));assert.equal(scan.partial,false);}finally{fs.rmSync(tmp,{recursive:true,force:true});}
});

test('glob respects nested .gitignore rules by default and can explicitly include ignored paths',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-glob-ignore-')),root=path.join(tmp,'root');fs.mkdirSync(root);t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'.gitignore'),'*.log\n!keep.log\nbuild/\n');fs.mkdirSync(path.join(root,'build'));fs.mkdirSync(path.join(root,'src','nested'),{recursive:true});fs.writeFileSync(path.join(root,'src','.gitignore'),'nested/hidden.txt\n');
 for(const name of ['visible.txt','ignored.log','keep.log','build/out.txt','src/ok.txt','src/nested/hidden.txt'])fs.writeFileSync(path.join(root,name),'x');
 const policy=validatePolicy({profile:'balanced',roots:[root]}),engine=new ToolEngine(policy,new AuditLog(path.join(tmp,'audit.jsonl'),{failClosed:true}));
 const normal=JSON.parse((await engine.call('mizan_glob',{pattern:'*'})).content[0].text).results;
 assert.ok(normal.includes('visible.txt'));assert.ok(normal.includes('keep.log'));assert.ok(normal.includes('src/ok.txt'));assert.ok(!normal.includes('ignored.log'));assert.ok(!normal.includes('build/out.txt'));assert.ok(!normal.includes('src/nested/hidden.txt'));
 const all=JSON.parse((await engine.call('mizan_glob',{pattern:'*',respect_gitignore:false})).content[0].text).results;
 assert.ok(all.includes('ignored.log'));assert.ok(all.includes('build/out.txt'));assert.ok(all.includes('src/nested/hidden.txt'));
});
