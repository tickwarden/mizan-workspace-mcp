// What several test files share: an engine on empty folders, and calls that already read the answer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';

export const folder=(t,name='mizan-test-')=>{const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),name)));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
export function bench(t,policy={},options={},audit=null){
 const base=folder(t),root=path.join(base,'root');fs.mkdirSync(root);const before=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=path.join(base,'state');t.after(()=>{if(before===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=before;});
 const engine=new ToolEngine(validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true},guard:{mode:'off'},...policy}),audit,options);t.after(()=>engine.dispose());
 /** The answer of a tool, read as JSON when it is JSON. */
 const use=async(name,args={})=>{const result=await engine.call(`mizan_${name}`,args),text=result.content[0].text;assert.equal(result.isError,undefined,`${name} ${JSON.stringify(args)}: ${text}`);try{return JSON.parse(text);}catch{return text;}};
 const fails=async(name,args,pattern)=>{const result=await engine.call(`mizan_${name}`,args);assert.equal(result.isError,true,`${name} ${JSON.stringify(args)} should fail: ${result.content[0].text}`);assert.match(result.content[0].text,pattern);};
 const at=(...parts)=>path.join(engine.policy.roots[0],...parts),put=(name,text='',when)=>{fs.mkdirSync(path.dirname(at(name)),{recursive:true});fs.writeFileSync(at(name),text);if(when)fs.utimesSync(at(name),when,when);},text=name=>fs.readFileSync(at(name),'utf8'),has=name=>fs.existsSync(at(name));
 return{base,root,engine,use,fails,at,put,text,has};
}
export const DAY=86_400_000;
