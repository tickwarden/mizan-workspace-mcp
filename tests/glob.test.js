import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {compileGlob} from '../src/glob.js';
import {walkWorkspace} from '../src/gitignore.js';

const match=(pattern,value,options)=>compileGlob(pattern,options)(value);
/** The same rules as a regular expression. Correct, but some patterns take it minutes. */
function reference(pattern){let out='';for(let i=0;i<pattern.length;i++){const c=pattern[i];if(c!=='*')out+=c==='?'?'[^/]':c.replace(/[.+^${}()|[\]\\]/g,'\\$&');else if(pattern[i+1]!=='*')out+='[^/]*';else{while(pattern[i+1]==='*')i++;if(pattern[i+1]==='/'){i++;out+='(?:.*/)?';}else out+='.*';}}return new RegExp(`^${out}$`,'s');}

test('wildcards mean the same as the equivalent regular expression',()=>{
 let seed=7;const next=n=>{seed=(seed*1103515245+12345)&0x7fffffff;return seed%n;},parts=['a','b','/','*','**','**/','?','.'],chars=['a','b','/','.'];
 for(let i=0;i<30_000;i++){
  const pattern=Array.from({length:1+next(6)},()=>parts[next(8)]).join(''),value=Array.from({length:next(9)},()=>chars[next(4)]).join('');
  assert.equal(match(pattern,value),reference(pattern).test(value),`${pattern} on ${value}`);
 }
});
test('character classes, escapes, letter case and patterns for whole arguments',()=>{
 const classes={classes:true};
 assert.equal(match('[a-c]x','bx',classes),true);assert.equal(match('[!a-c]x','bx',classes),false);assert.equal(match('[!a]','/',classes),false);
 assert.equal(match('[z-a]x','bx',classes),false);assert.equal(match('[a','[a',classes),true);assert.equal(match('\\*x','*x',classes),true);assert.equal(match('\\*x','ax',classes),false);
 assert.equal(match('[a]','[a]'),true);assert.equal(match('*.LOG','a.log',{ignoreCase:true}),true);assert.equal(match('?','😀'),true);
 assert.equal(match('*/etc*','--file=/etc/passwd',{paths:false}),true);assert.equal(match('a?b','a/b',{paths:false}),true);
});
test('hostile patterns finish at once',()=>{
 const started=Date.now();assert.equal(match('*a'.repeat(24)+'b','a'.repeat(300)),false);assert.equal(match('**/'.repeat(30)+'x','a/'.repeat(300)),false);
 assert.equal(match('*rm*-rf*','rm'.repeat(200_000),{paths:false}),false);assert.ok(Date.now()-started<3000);
});

test('.gitignore: a bad line, a kept folder, a large skipped folder and a single file',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mizan-ignore-')));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const put=(name,text='x')=>{fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});fs.writeFileSync(path.join(root,name),text);},files=(options,max=1000)=>{const scan=walkWorkspace(root,root,max,options);return{...scan,items:scan.items.filter(x=>fs.statSync(x).isFile()).map(x=>path.relative(root,x)).sort()};};
 put('.gitignore','[z-a]\nhidden.txt\n*.log\n!logs/\n# note\n\\#kept-out\nspace.txt   \n');for(const name of ['hidden.txt','logs/a.log','logs/b.txt','#kept-out','space.txt','deep/hidden.txt'])put(name);
 assert.deepEqual(files().items,['.gitignore','logs/b.txt']);
 for(let i=0;i<60;i++)put(`.git/objects/${i}`);
 const skip=file=>path.relative(root,file).split(path.sep)[0]==='.git',few=files({skip},20);assert.equal(few.partial,false);assert.deepEqual(few.items,['.gitignore','logs/b.txt']);
 assert.equal(files({},20).partial,true);
 assert.deepEqual(walkWorkspace(root,path.join(root,'logs','b.txt')).items,[path.join(root,'logs','b.txt')]);
});
