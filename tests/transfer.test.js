import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {sha256} from '../src/paths.js';

function fixture(t,{fs:limits={},sources=['uploads']}={}){
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mizan-transfer-'))),root=path.join(base,'ws');for(const dir of [root,...sources.map(x=>path.join(base,x)),path.join(base,'state')])fs.mkdirSync(dir);
 const before=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=path.join(base,'state');t.after(()=>{if(before===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=before;fs.rmSync(base,{recursive:true,force:true});});
 const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true,...limits},transfer:{sources:sources.map(x=>path.join(base,x))}}),engine=new ToolEngine(policy,null);
 const call=async(name,args={})=>{const result=await engine.call(name,args);return result.isError?result.content[0].text:JSON.parse(result.content[0].text);};
 return{base,root,uploads:path.join(base,sources[0]),engine,policy,call,copy:args=>call('mizan_transfer_file',args)};
}
test('a file is copied by full or relative path, listed, guarded against overwriting and can be undone',async t=>{
 const f=fixture(t),file=path.join(f.uploads,'in','data.bin'),bytes=Buffer.from([0,1,2,255]);fs.mkdirSync(path.dirname(file));fs.writeFileSync(file,bytes);fs.writeFileSync(path.join(f.uploads,'.env'),'A=1');
 const listed=await f.copy({action:'sources'});assert.deepEqual(listed.sources,[{path:f.uploads,files:[{path:'in/data.bin',bytes:4}],partial:false}]);
 const first=await f.copy({source_path:file,dest_path:'new/data.bin',mkdirp:true});assert.deepEqual(first,{copied:true,path:'new/data.bin',bytes:4,sha256:sha256(bytes),overwrote:false});
 assert.match(await f.copy({source_path:'in/data.bin',dest_path:'new/data.bin'}),/destination_exists/);
 assert.match(await f.copy({source_path:'in/data.bin',dest_path:'new/data.bin',overwrite:true}),/hash_precondition/);
 fs.writeFileSync(file,'second');assert.equal((await f.copy({source_path:'in/data.bin',dest_path:'new/data.bin',overwrite:true,if_hash:first.sha256})).overwrote,true);
 const target=path.join(f.root,'new','data.bin');assert.equal(fs.readFileSync(target,'utf8'),'second');
 await f.call('mizan_undo');assert.deepEqual(fs.readFileSync(target),bytes);await f.call('mizan_undo');assert.equal(fs.existsSync(target),false);
});
test('links, secrets, large files and everything outside the listed folders are refused',async t=>{
 const f=fixture(t,{fs:{maxWriteBytes:64}}),outside=path.join(f.base,'outside.txt');fs.writeFileSync(outside,'outside');
 fs.symlinkSync(outside,path.join(f.uploads,'link'));fs.symlinkSync(f.base,path.join(f.uploads,'dir'));fs.linkSync(outside,path.join(f.uploads,'hard'));fs.writeFileSync(path.join(f.uploads,'large'),'x'.repeat(65));fs.writeFileSync(path.join(f.uploads,'.env'),'A=1');fs.writeFileSync(path.join(f.uploads,'token'),`ghp_${'a'.repeat(36)}`);fs.writeFileSync(path.join(f.uploads,'ok'),'ok');
 for(const[source_path,error]of[['link',/source_symlink_refused/],['dir/outside.txt',/source_symlink_refused/],['hard',/single_link/],['large',/file_too_large/],['.env',/source_sensitive_path/],['token',/possible_secret_detected/],['none',/source_not_found/],['../outside.txt',/source_not_allowlisted/],[outside,/source_not_allowlisted/],[f.uploads,/source_not_allowlisted/]])assert.match(String(await f.copy({source_path,dest_path:'x'})),error,source_path);
 assert.match(await f.copy({source_path:'ok',dest_path:'x',max_bytes:1}),/file_too_large/);assert.match(await f.copy({source_path:'ok',dest_path:'../x'}),/outside_roots/);assert.match(await f.copy({source_path:'ok',dest_path:'.env'}),/protected_path/);assert.match(await f.copy({source_path:'ok'}),/required/);
 assert.deepEqual(fs.readdirSync(f.root),[]);
});
test('the tool exists only with source folders, and unsafe folders are rejected',t=>{
 const f=fixture(t),names=policy=>new ToolEngine(policy,null).definitions().map(x=>x.name),make=sources=>validatePolicy({roots:[f.root],fs:{allowWrite:true},transfer:{sources}});
 assert.ok(names(f.policy).includes('mizan_transfer_file'));assert.ok(!names(make([])).includes('mizan_transfer_file'));
 for(const[sources,error]of[[[f.root],/overlap/],[[f.base],/overlap/],[['uploads'],/absolute/],[[path.join(f.base,'missing')],/not an existing folder/],[[os.homedir()],/home directory/],[['/'],/filesystem root|overlap/],[[f.uploads,f.uploads],/unique/]])assert.throws(()=>make(sources),error);
});
