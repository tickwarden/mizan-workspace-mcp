// Faults found in 0.8.0. Each test failed there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
import {EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {lintPolicy,loadPolicy,validatePolicy} from '../src/policy.js';
import {loosening} from '../src/policy-diff.js';
import {ToolEngine} from '../src/tools.js';
import {WorkspaceStore} from '../src/workspace-store.js';
import {AuditLog,verifyAudit,verifyAuditFile} from '../src/audit.js';
import {InputStore} from '../src/input.js';
import {ShareStore} from '../src/share.js';
import {LocalAccounts} from '../src/accounts.js';
import {StateStore} from '../src/state.js';
import {createMcpHandler} from '../src/mcp.js';
import {sanitizeFetchedHtml} from '../src/html.js';
import {scanResult} from '../src/injection-scan.js';
import {fetchPage} from '../src/html.js';

const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url)),windows=process.platform==='win32';
function fixture(t,patch={}){
 const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mizan-faults-'))),root=path.join(base,'ws'),state=path.join(base,'state');fs.mkdirSync(root);fs.mkdirSync(state);
 const before=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=state;t.after(()=>{if(before===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=before;fs.rmSync(base,{recursive:true,force:true});});
 const policy=validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true},...patch}),open=(options={})=>{const engine=new ToolEngine(options.policy??policy,null,{owner:'local:a',...options});return Object.assign(async(name,args={})=>{const result=await engine.call(name,args),text=result.content[0].text;return result.isError?text:text.startsWith('{')||text.startsWith('[')?JSON.parse(text):text;},{engine});};
 return{base,root,state,policy,open,call:open()};
}
const shell=(extra={})=>({shell:{enabled:true,allowCommands:['*'],sandbox:'off',...extra}});
const account=(f,patch={})=>{const store=new WorkspaceStore(f.state),workspace=store.open('local:a','local:a');return{store,workspace,call:f.open({policy:{...f.policy,roots:[workspace.root],...patch},workspaceStore:store,workspaceIdentity:'local:a',workspaceId:workspace.id})};};

test('mizan_stop clears the session, works without accounts and can start an empty environment',async t=>{
 const f=fixture(t,shell());await f.call('mizan_add_var',{name:'KEY',value:'v'});await f.call('mizan_schedule',{action:'create',tool:'mizan_status',delay_seconds:60});
 if(!windows)await f.call('mizan_shell',{argv:['sleep','30'],background:true});
 const stopped=await f.call('mizan_stop',{title:'Done',reason:'All finished'});assert.equal(stopped.variables_cleared,1);assert.deepEqual([stopped.directive.name,stopped.directive.title,stopped.environment],['end_conversation','Done',null]);
 assert.deepEqual([await f.call('mizan_list_vars'),await f.call('mizan_schedule',{action:'list'}),await f.call('mizan_jobs')],[[],[],[]]);
 assert.equal((await f.call('mizan_stop',{title:'x',reason:'y',directive:'none'})).directive,null);assert.match(await f.call('mizan_stop',{title:'x'}),/reason:required/);
 assert.match(await f.call('mizan_stop',{title:'x',reason:'y',reset_environment:true}),/reset_environment_needs_account_workspaces/);
 const own=account(f);await own.call('mizan_write',{path:'a',content:'1'});const reset=await own.call('mizan_stop',{title:'x',reason:'y',reset_environment:true});assert.equal(reset.environment.label,'stop');assert.deepEqual(await own.call('mizan_list'),{entries:[]});assert.equal(fs.existsSync(path.join(own.workspace.root,'a')),true);
});
test('a command that cannot start does not use up the shell for good',{skip:windows},async t=>{
 const f=fixture(t,shell()),echo=()=>f.call('mizan_shell',{argv:['echo','ok']});
 for(let i=0;i<4;i++)assert.match(await f.call('mizan_shell',{argv:['echo','x'.repeat(300_000)]}),/arguments_too_long/);
 assert.equal((await echo()).stdout,'ok\n');assert.match(await f.call('mizan_add_var',{name:'V',value:'a\0b'}),/variable_contains_nul/);
 assert.match(await f.call('mizan_shell',{argv:['a\\b']}),/invalid_argv/);fs.writeFileSync(path.join(f.root,'file'),'');assert.match(await f.call('mizan_shell',{argv:['echo'],cwd:'file'}),/cwd_is_not_a_directory/);
 if(process.env.HOME)assert.equal((await f.call('mizan_shell',{argv:['sh','-c','echo $HOME']})).stdout.trim(),process.env.HOME);
});
test('a program that leaves its process group cannot outlast the time limit',{skip:process.platform!=='linux'},async t=>{
 const f=fixture(t,shell()),started=Date.now(),result=await f.call('mizan_shell',{argv:['sh','-c','echo $$; setsid sleep 8'],timeout_ms:300});assert.equal(result.timed_out,true);assert.ok(Date.now()-started<5000);
});
test('variables cannot turn an allowed command into another program',async t=>{
 const narrow=fixture(t,shell({allowCommands:['git diff']})).call;
 for(const name of ['GIT_EXTERNAL_DIFF','GIT_SSH_COMMAND','PAGER','EDITOR','PYTHONSTARTUP','NODE_PATH','PERL5OPT','npm_config_script_shell','MAKEFLAGS'])assert.match(String(await narrow('mizan_add_var',{name,value:'x'})),/variable_can_start_other_programs/,name);
 assert.deepEqual(await narrow('mizan_add_var',{name:'node_env',value:'test'}),{name:'NODE_ENV'});
 const wide=fixture(t,shell()).call;assert.deepEqual(await wide('mizan_add_var',{name:'PAGER',value:'cat'}),{name:'PAGER'});for(const name of ['LD_PRELOAD','LD_LIBRARY_PATH','DYLD_INSERT_LIBRARIES','PATH'])assert.match(await wide('mizan_add_var',{name,value:'x'}),/invalid_variable_name/);
 assert.deepEqual(await wide('mizan_delete_var',{name:' pager '}),{deleted:true,name:'PAGER'});
});
test('undo: a failed edit leaves no entry, and conversations of one account share the journal',async t=>{
 const f=fixture(t),write=(call,name)=>call('mizan_write',{path:name,content:'1'});await write(f.call,'a');await write(f.call,'b');const second=f.open();await write(second,'c');
 const rename=fs.renameSync;let failed=false;fs.renameSync=(from,to)=>{if(!failed&&to.endsWith('/b')){failed=true;throw new Error('disk full');}return rename(from,to);};
 try{assert.match(await f.call('mizan_edit',{edits:['a','b'].map(name=>({path:name,old_str:'1',new_str:'2'}))}),/disk full/);}finally{fs.renameSync=rename;}
 assert.deepEqual([fs.readFileSync(path.join(f.root,'a'),'utf8'),fs.readFileSync(path.join(f.root,'b'),'utf8')],['1','1']);
 for(const name of ['c','b','a'])assert.equal((await f.call('mizan_undo')).path,name);assert.equal((await second('mizan_undo')).reason,'empty_journal');assert.deepEqual(fs.readdirSync(f.root),[]);
});
test('trash survives a half-written index line',async t=>{
 const f=fixture(t);for(const name of ['a','b'])await f.call('mizan_write',{path:name,content:name});const a=await f.call('mizan_trash',{path:'a'});fs.appendFileSync(path.join(f.root,'.mizan-trash','index.jsonl'),'{"id":"to');
 const b=await f.call('mizan_trash',{path:'b'});assert.equal((await f.call('mizan_trash_list')).entries.length,2);for(const{id}of[a,b])assert.equal((await f.call('mizan_restore',{id})).id,id);assert.deepEqual(fs.readdirSync(f.root).sort(),['.mizan-trash','a','b']);
});
test('environments: switching clears the session, old ones can be deleted, copies keep modes and hidden files',async t=>{
 const f=fixture(t),{call,store,workspace}=account(f);fs.writeFileSync(path.join(workspace.root,'run.sh'),'x',{mode:0o755});for(const name of ['.env','node_modules/x','.git/config']){fs.mkdirSync(path.dirname(path.join(workspace.root,name)),{recursive:true});fs.writeFileSync(path.join(workspace.root,name),'x');}
 const copy=await call('mizan_new_environment',{label:'copy',carry_files:true});assert.deepEqual([copy.files,copy.partial,copy.skipped_dependencies],[3,false,['node_modules']]);if(!windows)assert.equal(fs.statSync(path.join(copy.root,'run.sh')).mode&0o777,0o755);
 await call('mizan_add_var',{name:'V',value:'1'});assert.equal((await call('mizan_workspace',{action:'switch',environment:'base'})).variables_cleared,1);
 const remove=(environment,confirm)=>call('mizan_workspace',{action:'delete',environment,...(confirm?{confirm}:{})});
 assert.match(await remove('base',true),/base_environment/);assert.deepEqual([(await remove(copy.environment)).deleted,(await remove(copy.environment)).files],[false,3]);assert.ok(fs.existsSync(copy.root));
 for(let i=0;i<62;i++)store.rotate('local:a','local:a',{label:'x'});assert.match(await call('mizan_new_environment'),/workspace_environment_limit/);
 assert.equal((await remove(copy.environment,true)).deleted,true);assert.equal(fs.existsSync(copy.root),false);assert.match(await remove(store.open('local:a','local:a').record.current,true),/current_environment/);assert.equal((await call('mizan_new_environment')).label,'fresh');
});
test('schedules: only a pending one can be cancelled',async t=>{
 const f=fixture(t),{id}=await f.call('mizan_schedule',{action:'create',tool:'mizan_status',delay_seconds:1});await new Promise(done=>setTimeout(done,1200));
 assert.match(await f.call('mizan_schedule',{action:'cancel',id}),/schedule_not_pending: it is completed/);assert.equal((await f.call('mizan_schedule',{action:'get',id})).status,'completed');
});
test('one account cannot use up the forms and shares of the others',t=>{
 const f=fixture(t),forms=new InputStore(),shares=new ShareStore();fs.writeFileSync(path.join(f.root,'f'),'x');
 assert.throws(()=>{for(let i=0;i<40;i++)forms.create('a','http://x',{title:'t'});},/input_request_limit/);assert.ok(forms.create('b','http://x',{title:'t'}).url);
 assert.throws(()=>{for(let i=0;i<40;i++)shares.create(f.policy,'a',{path:'f'});},/share_item_limit/);assert.ok(shares.create(f.policy,'b',{path:'f'}));
});
test('forms: a question without options, an expired wait and an oversized answer',async()=>{
 let now=1000;const forms=new InputStore(()=>now),{request_id:id}=forms.create('a','http://x',{question:'Why?'},{mode:'ask'});assert.throws(()=>forms.create('a','http://x',{question:'Why?',allow_custom:false},{mode:'ask'}),/options_required/);
 const answer=async(method,chunks=[])=>{const seen={headers:{}},res={setHeader(k,v){seen.headers[k]=v;},writeHead(status,headers){seen.status=status;Object.assign(seen.headers,headers);},end(body){seen.body=body;}};const req={method,headers:{'content-type':'application/x-www-form-urlencoded',origin:'http://x'},iterator:async function*(){yield*chunks;}};await forms.handle(req,res,`/ui/input/${id}`,'http://x');return seen;};
 const page=await answer('GET');assert.equal(page.status,200);assert.match(page.body,/Your answer/);assert.equal((await answer('POST',[Buffer.alloc(70_000,97)])).status,413);
 const waiting=forms.wait('a',id,60_000);now+=16*60_000;forms.prune();forms.notify(id);assert.equal(forms.view(await waiting).status,'expired');
});
test('policy: folders that expose accounts or the home folder, empty lists and raised limits',t=>{
 const f=fixture(t),file=path.join(f.base,'config.json'),save=raw=>fs.writeFileSync(file,JSON.stringify(raw)),make=raw=>validatePolicy({profile:'balanced',roots:[f.root],...raw});
 assert.throws(()=>validatePolicy({roots:[path.dirname(os.homedir())]}),/home directory/);
 process.env.MIZAN_STATE_DIR=path.join(f.root,'later','state');save({roots:[f.root]});assert.throws(()=>loadPolicy(file),/state folder/);process.env.MIZAN_STATE_DIR=f.state;assert.equal(loadPolicy(file).roots[0],f.root);
 const on=make({shell:{enabled:true,allowCommands:['ls']},tools:{perMinute:{mizan_shell:5}}}),empty=make({shell:{enabled:true,allowCommands:[]},tools:{perMinute:{mizan_shell:5}}});
 assert.deepEqual(loosening(on,empty),[]);assert.match(lintPolicy(empty).map(x=>x.message).join(),/every command is refused/);
 assert.deepEqual(loosening(on,make({shell:{enabled:true,allowCommands:['ls'],timeoutMs:60_000},admin:{host:'0.0.0.0'}})),['shell.timeoutMs rises from 15000 to 60000','tools.perMinute.mizan_shell is removed','admin.host becomes 0.0.0.0: other computers can connect']);
});
test('mizan policy set reaches nested settings and leaves a bad value unsaved',t=>{
 const f=fixture(t),run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:f.root,encoding:'utf8',env:{...process.env,HOME:f.base,USERPROFILE:f.base,MIZAN_CONFIG:'',MIZAN_ROOTS:''}});assert.equal(run('init').status,0);
 assert.equal(run('policy','set','shell.container.memoryMb','256').status,0);const file=path.join(f.state,'config.json');assert.equal(JSON.parse(fs.readFileSync(file)).shell.container.memoryMb,256);
 const before=fs.readFileSync(file,'utf8');for(const args of [['shell.container.memoryMb','1'],['shell.enabled.x','1'],['shell.container.__proto__','{}'],['a.b.c.d','1']])assert.equal(run('policy','set',...args).status,2);assert.equal(fs.readFileSync(file,'utf8'),before);
});
test('audit: a log larger than the read block is checked, repaired and shown from its end',t=>{
 const f=fixture(t),file=path.join(f.base,'log');let prev='0'.repeat(64),text='';for(let seq=0;seq<6000;seq++){const body={seq,prev,type:'é'.repeat(100)};prev=crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');text+=`${JSON.stringify({...body,hash:prev})}\n`;}
 fs.writeFileSync(file,`${text}{"seq":60`);assert.deepEqual(verifyAudit(text),{ok:true,entries:6000,head:prev});
 const log=new AuditLog(file);assert.equal(log.seq,6001);assert.deepEqual(verifyAuditFile(file),{ok:true,entries:6001,head:log.prev});assert.deepEqual(log.tail(2).map(x=>JSON.parse(x).type),['é'.repeat(100),'audit_recovered']);assert.throws(()=>log.export(1000),/too_large/);
 fs.writeFileSync(file,text.replace('"seq":4000','"seq":4001'));assert.equal(verifyAuditFile(file).brokenAt,4000);
});
test('a password reset from another process ends the lock',async t=>{
 const f=fixture(t),accounts=new LocalAccounts(f.state),password='correct horse 1';await accounts.create('alice',password);for(let i=0;i<8;i++)await accounts.verify('alice','wrong');assert.equal(await accounts.verify('alice',password),false);
 const code=`const{LocalAccounts}=await import(${JSON.stringify(new URL('../src/accounts.js',import.meta.url).href)});console.log(await new LocalAccounts(${JSON.stringify(f.state)}).resetPassword('alice'));`;
 const next=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8'}).stdout.trim();assert.ok(next);assert.equal(await accounts.verify('alice',next),true);
});
test('a refresh token is recognised after it was replaced',t=>{
 const f=fixture(t),state=new StateStore(f.state),grant=state.addGrant({access:'a1',refresh:'r1',sub:'local:a',login:'a',session:'s',clientId:'c'});state.rotate(grant,{access:'a2',refresh:'r2'});
 assert.equal(state.refresh('r1'),null);assert.equal(state.replaced('r1'),grant);assert.equal(state.refresh('r2'),grant);assert.equal(state.replaced('r2'),null);assert.equal(state.replaced(''),null);
});
test('MCP: a message without an id is never answered and an invalid id is refused',async t=>{
 const f=fixture(t),handle=createMcpHandler(f.call.engine);assert.equal(await handle({jsonrpc:'2.0',method:'tools/call',params:{name:'mizan_write',arguments:{path:'x',content:'x'}}}),null);assert.deepEqual(fs.readdirSync(f.root),[]);
 assert.equal((await handle({jsonrpc:'2.0',id:null,method:'ping'})).error.code,-32600);assert.deepEqual(await handle({jsonrpc:'2.0',id:0,method:'ping'}),{jsonrpc:'2.0',id:0,result:{}});
});
test('web pages: hostile markup is handled at once and active content does not get through',()=>{
 const started=Date.now();for(const text of ['<link '.repeat(100_000),'<a "'.repeat(150_000),'<script>'.repeat(80_000),`<a${' '.repeat(500_000)}`,'<!--'.repeat(100_000)])sanitizeFetchedHtml(text);scanResult({content:[{type:'text',text:`<${' '.repeat(190_000)}`}]});assert.ok(Date.now()-started<5000);
 for(const[html,clean]of[['<a href="java&#115;cript:alert(1)" title="a>b">x</a>','<a title="a>b">x</a>'],['<img src=x onerror=alert(1)>tail','<img>tail'],['<svg/onload=alert(1)>text','text'],['<script>"</p>"</script >after','after'],['<!-- <b> --><p style="x">ok</p>','<p>ok</p>'],['1 < 2 and a<b>c</b>','1 < 2 and a<b>c</b>'],['<a href="unclosed','']])assert.equal(sanitizeFetchedHtml(html),clean);
});
test('web pages: an unusable redirect is an error, not a crash, and old encodings are read',async t=>{
 const f=fixture(t,{network:{enabled:true,allowDomains:['*']}}),request=https.request;t.after(()=>{https.request=request;});
 const reply=(statusCode,headers,body=Buffer.alloc(0))=>{https.request=(options,callback)=>{const req=new EventEmitter();req.destroy=()=>{};req.end=()=>setImmediate(()=>{const res=Object.assign(new EventEmitter(),{statusCode,headers,resume(){}});callback(res);res.emit('data',body);res.emit('end');});return req;};};
 reply(302,{location:'http://['});await assert.rejects(fetchPage(f.policy,{url:'https://1.1.1.1/'}),/invalid_redirect/);
 reply(200,{'content-type':'text/html; charset=windows-1254'},Buffer.from([0xfe,0xfd,0xf0]));assert.match(JSON.stringify(await fetchPage(f.policy,{url:'https://1.1.1.1/'})),/şığ/);
});
