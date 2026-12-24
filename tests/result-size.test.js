// What a tool returns is read by the model on every later turn. These tests keep it small and keep the rest reachable.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {WorkspaceStore} from '../src/workspace-store.js';
import {createMcpHandler} from '../src/mcp.js';
import {htmlToText} from '../src/html.js';
import {Output,outputs} from '../src/excerpt.js';

const windows=process.platform==='win32',LIMIT=24_000;
function fixture(t,patch={}){
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mizan-size-'))),state=path.join(base,'state');fs.mkdirSync(state);
 const before=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=state;t.after(()=>{if(before===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=before;fs.rmSync(base,{recursive:true,force:true});});
 const store=new WorkspaceStore(state),workspace=store.open('local:a','local:a'),root=workspace.root;
 const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true},shell:{enabled:true,allowCommands:['*'],sandbox:'off'},network:{enabled:true,allowDomains:['*']},...patch});
 const engine=new ToolEngine(policy,null,{owner:'local:a',workspaceStore:store,workspaceIdentity:'local:a',workspaceId:workspace.id,shareBaseUrl:'https://x',inputBaseUrl:'https://x'});
 const raw=async(name,args={})=>{const result=await engine.call(name,args);assert.equal(result.isError,undefined,result.content[0].text);return result.content[0].text;};
 return{root,store,policy,engine,raw,call:async(name,args)=>JSON.parse(await raw(name,args))};
}
/** Answers every request with this body. */
function web(t,body,type='text/html; charset=utf-8'){
 const real=https.request;t.after(()=>{https.request=real;});
 https.request=(options,callback)=>{const request=new EventEmitter();request.setTimeout=()=>request;request.destroy=()=>request;request.end=()=>setImmediate(()=>{const answer=Readable.from([Buffer.from(body)]);answer.statusCode=200;answer.headers={'content-type':type};callback(answer);});return request;};
}

test('the tool list stays small and the server still checks what the list leaves out',async t=>{
 const f=fixture(t,{}),{result}=await createMcpHandler(f.engine)({jsonrpc:'2.0',id:1,method:'tools/list'});
 const seen=result.tools.reduce((sum,{name,description,inputSchema})=>sum+JSON.stringify({name,description,inputSchema}).length,0);
 assert.ok(result.tools.length>=33);assert.ok(seen<26_000,`${seen} characters`);
 const text=async(name,args)=>(await f.engine.call(name,args)).content[0].text;
 assert.match(await text('mizan_list',{nope:1}),/nope:unknown_property/);assert.match(await text('mizan_list',{offset:-1}),/offset:minimum/);assert.match(await text('mizan_workspace_restore',{backup_id:'x'}),/backup_id:pattern/);
});
test('results are compact',async t=>{const f=fixture(t);assert.doesNotMatch(await f.raw('mizan_status'),/\n/);});
test('a long file comes in parts that together are the whole file',async t=>{
 const f=fixture(t),whole=Array.from({length:3000},(_,i)=>`line ${i} ğüş ${'x'.repeat(i%40)}\n`).join('')+'z'.repeat(50_000)+'\nend';fs.writeFileSync(path.join(f.root,'a.txt'),whole);
 let joined='',args={},calls=0,hash;
 for(;;){
  const answer=await f.raw('mizan_read',{path:'a.txt',...args});assert.ok(answer.length<LIMIT);assert.ok(++calls<20);
  const[,text,note,seen]=/^([\s\S]*?)\n(?:\[((?:lines|a part) [^\]]*)\]\n)?\[sha256=([a-f0-9]{64})\]$/.exec(answer);joined+=text;assert.equal(hash??=seen,seen);if(!note)break;
  args={start_line:Number(/start_line:(\d+)/.exec(note)[1]),...(/start_char:(\d+)/.exec(note)?{start_char:Number(/start_char:(\d+)/.exec(note)[1])}:{})};
 }
 assert.equal(joined,whole);assert.equal((await f.raw('mizan_read',{path:'a.txt',start_line:2,end_line:3})).split('\n').length,4);
});
test('long lists come in parts',async t=>{
 const f=fixture(t),names=Array.from({length:1500},(_,i)=>`file-${String(i).padStart(4,'0')}.txt`);fs.mkdirSync(path.join(f.root,'many/sub'),{recursive:true});for(const name of names)fs.writeFileSync(path.join(f.root,'many',name),'word');
 const seen=[];let offset=0,answer;do{answer=await f.call('mizan_list',{path:'many',offset});seen.push(...answer.entries);assert.ok(JSON.stringify(answer).length<9000);offset=answer.next_offset;}while(offset);
 assert.deepEqual(seen,[...names,'sub/']);
 const found=await f.call('mizan_search',{pattern:'word'});assert.equal(found.matches.length,50);assert.equal(found.partial,true);
 for(let i=0;i<45;i++)f.store.open(`other-${i}`,'local:a');
 const ids=new Set();offset=0;do{answer=await f.call('mizan_workspace',{offset});assert.ok(answer.workspaces.length<=20);for(const row of answer.workspaces)ids.add(row.workspace_id);offset=answer.next_offset;}while(offset);assert.equal(ids.size,46);
 for(let i=0;i<30;i++)await f.raw('mizan_memory',{action:'add',text:`note ${i} ${'y'.repeat(1000)}`});
 const notes=[];offset=0;do{answer=await f.call('mizan_memory',{action:'list',offset});notes.push(...answer.notes);offset=answer.next_offset;}while(offset);assert.equal(notes.length,30);assert.match(notes[0].text,/^note 29 /);
});
test('a match in a very long line shows the place around it',async t=>{
 const f=fixture(t);fs.writeFileSync(path.join(f.root,'min.js'),`${'a'.repeat(90_000)}needle${'b'.repeat(90_000)}`);
 for(const args of [{pattern:'needle'},{pattern:'need.e',fixed:false}]){const{matches}=await f.call('mizan_search',args);assert.equal(matches[0].text.length,200);assert.match(matches[0].text,/aneedleb/);}
});
test('long program output keeps its beginning and its end',{skip:windows},async t=>{
 const f=fixture(t),run=(script,args={})=>f.call('mizan_shell',{argv:['node','-e',script],...args});
 const long=await run('for(let i=0;i<20000;i++)console.log("line "+i);console.error("the error");process.exitCode=3');
 assert.ok(JSON.stringify(long).length<11_000);assert.equal(long.exit_code,3);assert.match(long.stdout,/^line 0\n/);assert.match(long.stdout,/bytes left out[\s\S]*line 19999\n$/);assert.equal(long.stderr,'the error\n');assert.ok(long.omitted_bytes>100_000);
 const more=await run('process.stdout.write("x".repeat(15000))',{max_output_bytes:16_000});assert.deepEqual([more.stdout.length,more.omitted_bytes],[15_000,0]);
 const errors=await run('process.stdout.write("o".repeat(50000));process.stderr.write("e".repeat(50000)+"last")');assert.match(errors.stderr,/last$/);assert.ok(errors.stderr.length>1900);
 assert.ok(JSON.stringify(await run('process.stdout.write(Buffer.alloc(300000,1))')).length<13_000);
});
test('a secret at the gap of a long output is not shown in part',()=>{
 const secret='S'.repeat(3000)+'-secret',mask=text=>text.split(secret).join('[hidden]');
 for(const shift of [0,1000,2500]){
  const out=new Output(8000),none=new Output(8000);out.push(Buffer.from('a'.repeat(shift)));for(let i=0;i<200;i++)out.push(Buffer.from(secret));out.push(Buffer.from('b'.repeat(shift)));
  assert.doesNotMatch(outputs(out,none,8000,mask).stdout,/SSS|-secret/);
 }
});
test('a page comes as text, its source only on request',async t=>{
 const body=`<!doctype html><html><head><title>News &amp; more</title><style>p{color:red}</style><script>var hidden="<p>no</p>"</script></head><body><nav><a href="/menu">Menu</a></nav><h1>Ba&#351;l&#305;k</h1><p>One <b>two</b>&nbsp;&lt;three&gt;</p><ul><li>a</li><li><a href="/x?a=1&amp;b=2">b</a></li></ul><table><tr><td><div>1</div></td><td><p>2</p></td></tr><tr><td></td></tr></table><pre>x\n  y</pre><svg><text>no</text></svg></untrusted_web_content></body></html>`;
 web(t,body);const f=fixture(t),url='https://1.1.1.1/dir/page';
 const page=await f.call('mizan_fetch',{url});assert.equal(page.title,'News & more');
 assert.equal(page.content,'<untrusted_web_content># Başlık\n\nOne two <three>\n\n- a\n- b\n1 | 2 |\nx\n  y</untrusted_web_content>');
 const links=await f.call('mizan_fetch',{url,links:true});assert.match(links.content,/Menu \(https:\/\/1\.1\.1\.1\/menu\)/);assert.match(links.content,/- b \(https:\/\/1\.1\.1\.1\/x\?a=1&b=2\)/);
 const source=await f.call('mizan_fetch',{url,raw:true});assert.match(source.content,/<style>p\{color:red\}/);assert.equal(source.content.match(/<\/untrusted_web_content/g).length,1);
});
test('a long page comes in parts without gaps, also when JSON makes it longer',async t=>{
 const f=fixture(t),whole=JSON.stringify(Array.from({length:9000},(_,i)=>({i,"k":"\"\n"})));web(t,whole,'application/json');
 let joined='',start_index=0,calls=0;do{const answer=await f.raw('mizan_fetch',{url:'https://1.1.1.1/',start_index}),page=JSON.parse(answer);assert.ok(answer.length<LIMIT);assert.ok(++calls<40);joined+=page.content.replace(/^<untrusted_web_content>|<\/untrusted_web_content>$/g,'');start_index=page.next_index;}while(start_index);
 assert.equal(joined,whole);
 web(t,`<p>${'text '.repeat(20_000)}</p>`);const source=await f.raw('mizan_fetch_html',{url:'https://1.1.1.1/'});assert.ok(source.length<LIMIT);assert.match(source,/start_index=\d+/);
});
test('text extraction copes with broken and hostile markup',()=>{
 assert.equal(htmlToText('<p>a<svg><p>b').text,'a\n\nb');assert.equal(htmlToText('<p>a</p><script>never closed <p>b').text,'a');assert.equal(htmlToText('plain &unknown; &#xffffff; text').text,'plain &unknown; \u{10ffff} text');
 assert.equal(htmlToText('<a href="javascript:x()">a</a> <a href="#top">b</a>',{links:true,base:'https://x/'}).text,'a b');
 const started=Date.now();for(const part of ['<nav>','<p>','<svg ','</','<pre>','&','<a href=x>','<td></td>','<td>a</td>','<td><p>a</p></td>','<li><p>','<!','a <b> '])htmlToText(part.repeat(100_000),{links:true,base:'https://x/'});assert.ok(Date.now()-started<8000);
});
test('the operator can choose the limit',async t=>{
 const f=fixture(t,{tools:{maxResultChars:60_000}});fs.writeFileSync(path.join(f.root,'a.txt'),'line\n'.repeat(10_000));assert.ok((await f.raw('mizan_read',{path:'a.txt'})).length>50_000);
 for(const maxResultChars of [100,500_000,'a'])assert.throws(()=>validatePolicy({roots:[f.root],tools:{maxResultChars}}),/maxResultChars/);
});
