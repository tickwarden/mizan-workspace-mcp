// Every option that 0.11.0 added to the log, workspaces, backups, notes, schedules, links and forms, at least once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {AuditLog} from '../src/audit.js';
import {WorkspaceStore} from '../src/workspace-store.js';
import {ShareStore} from '../src/share.js';
import {InputStore} from '../src/input.js';
import {bench,folder,DAY} from './helpers.js';

const unix={skip:process.platform==='win32'},shell={enabled:true,allowCommands:['*'],envAllow:['PATH']};
/** An account with a workspace of its own, as on a shared server. */
function account(t,policy={},options={}){
 const store=new WorkspaceStore(folder(t,'mizan-store-')),workspace=store.open('local:a','local:a'),b=bench(t,policy,{owner:'local:a',workspaceStore:store,workspaceIdentity:'local:a',workspaceId:workspace.id,...options});b.engine.policy={...b.engine.policy,roots:[workspace.root]};return{...b,store,workspace};
}
const respond=()=>{const seen={headers:{}};return{seen,setHeader(k,v){seen.headers[k]=v;},writeHead(status,headers){seen.status=status;Object.assign(seen.headers,headers);},end(body){seen.body=body;}};};

test('mizan_status: limits, usage, disk, activity, health, versions',async t=>{
 const b=bench(t);b.put('a.txt','12345');await b.use('read',{path:'a.txt'});await b.fails('read',{path:'none'},/./);const status=await b.use('status',{show:['limits','usage','disk','activity','health','versions']});
 assert.equal(status.limits.read_bytes,1_048_576);assert.deepEqual([status.usage.calls,status.usage.errors,status.usage.by_tool.mizan_read],[2,1,2]);assert.deepEqual([status.disk[0].files,status.disk[0].bytes],[1,5]);assert.ok(status.disk[0].free_bytes>0);
 assert.deepEqual(status.activity.map(x=>Boolean(x.error)),[true,false]);assert.deepEqual(status.health,{ok:true,locked_after_untrusted_content:null});assert.equal(status.versions.mizan,JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url))).version);assert.equal((await b.use('status')).usage,undefined);
});
test('mizan_audit_export: tail, summary, verify, tool, since, errors_only',async t=>{
 const log=new AuditLog(path.join(folder(t),'a.jsonl')),b=bench(t,{},{},log);b.put('a.txt','x');for(let i=0;i<3;i++)await b.use('read',{path:'a.txt'});await b.fails('read',{path:'none'},/./);await b.use('list');
 const tail=(await b.use('audit_export',{action:'tail',tool:'read',limit:2})).entries;assert.equal(tail.length,2);assert.equal(tail[0].type,'tool_error');assert.equal(tail[0].hash,undefined);assert.equal((await b.use('audit_export',{action:'tail',errors_only:true})).entries.length,1);
 const row=(await b.use('audit_export',{action:'summary'})).tools.find(x=>x.tool==='mizan_read');assert.deepEqual([row.calls,row.errors],[4,1]);assert.equal((await b.use('audit_export',{action:'summary',since:new Date(Date.now()+DAY).toISOString()})).tools.length,0);await b.fails('audit_export',{action:'tail',since:'soon'},/since_must_be/);
 assert.equal((await b.use('audit_export',{action:'verify'})).ok,true);fs.writeFileSync(log.file,fs.readFileSync(log.file,'utf8').replace('mizan_read','mizan_wrte'));assert.equal((await b.use('audit_export',{action:'verify'})).ok,false);
});
test('mizan_workspace: rename, compare, stats, recent, adopt with pattern and dry_run; no workspace of the account is out of reach',async t=>{
 const b=account(t),other=b.store.open('local:a2','local:a');fs.mkdirSync(path.join(other.root,'d'));fs.writeFileSync(path.join(other.root,'d','x.md'),'x');fs.writeFileSync(path.join(other.root,'y.txt'),'y');b.put('same.txt','s');fs.writeFileSync(path.join(other.root,'same.txt'),'s');b.put('z.js','zz');b.put('y.txt','Y',new Date(Date.now()-DAY));
 assert.equal((await b.use('workspace',{action:'rename',label:'main'})).label,'main');assert.equal((await b.use('workspace',{action:'current'})).label,'main');await b.fails('workspace',{action:'rename',label:'No good'},/invalid_environment_label/);
 const compared=await b.use('workspace',{action:'compare',workspace_id:other.id});assert.equal(compared.same,1);assert.deepEqual(compared.differences,[{path:'d/x.md',only:'there'},{path:'y.txt',here:1,there:1},{path:'z.js',only:'here'}]);
 const stats=await b.use('workspace',{action:'stats'});assert.deepEqual([stats.files,stats.largest[0].path],[3,'z.js']);assert.equal(stats.types.find(x=>x.type==='.txt').files,2);assert.equal((await b.use('workspace',{action:'recent'})).files.at(-1).name,'y.txt');
 const plan=await b.use('workspace',{action:'adopt',workspace_id:other.id,pattern:'*.md',dry_run:true});assert.deepEqual([plan.dry_run,plan.files],[true,1]);assert.equal(b.has('d'),false);assert.equal((await b.use('workspace',{action:'adopt',workspace_id:other.id,pattern:'*.md'})).files,1);assert.equal(b.text('d/x.md'),'x');assert.equal(b.text('y.txt'),'Y');
 const strange=b.store.open('local:b','local:b');await b.fails('workspace',{action:'compare',workspace_id:strange.id},/not_owned/);await b.fails('workspace',{action:'stats',workspace_id:strange.id},/not_owned/);
 for(let i=0;i<1005;i++)fs.writeFileSync(path.join(b.store.index,`${'0'.repeat(28)}${String(i).padStart(4,'0')}.json`),JSON.stringify({...strange.record,id:`${'0'.repeat(28)}${String(i).padStart(4,'0')}`}));assert.equal(b.store.count('local:a'),2);
});
test('mizan_workspace_backup: exclude, note, files, read, diff, pin; mizan_workspace_restore: paths, exclude, to, keep_newer, trash_extra, list',async t=>{
 const b=bench(t);b.put('a.txt','a1');b.put('b.txt','b1');b.put('d/c.txt','c1');b.put('big.iso','x');b.put('.env','KEY=1');
 const id=(await b.use('workspace_backup',{exclude:['*.iso'],note:'first state'})).backup_id,listed=(await b.use('workspace_backup',{action:'list'})).backups[0];assert.equal(listed.note,'first state');
 const held=await b.use('workspace_backup',{action:'files',backup_id:id});assert.deepEqual(held.files.map(x=>x.path),['a.txt','b.txt','d/c.txt']);assert.equal(held.hidden,1);assert.equal((await b.use('workspace_backup',{action:'files',backup_id:id,path:'d'})).files.length,1);
 assert.equal((await b.use('workspace_backup',{action:'read',backup_id:id,path:'d/c.txt'})).text,'c1');await b.fails('workspace_backup',{action:'read',backup_id:id,path:'.env'},/file_not_in_backup/);
 await new Promise(r=>setTimeout(r,5));// keep_newer compares milliseconds: the edit must come after the backup's millisecond
 b.put('a.txt','a2');fs.rmSync(b.at('b.txt'));b.put('new.txt','n');const diff=await b.use('workspace_backup',{action:'diff',backup_id:id});assert.deepEqual(diff.files,[{changed:'a.txt'},{deleted:'b.txt'},{added:'new.txt'}]);
 assert.equal((await b.use('workspace_backup',{action:'pin',backup_id:id})).pinned,true);for(let i=0;i<17;i++)await b.use('workspace_backup',{note:String(i)});const kept=(await b.use('workspace_backup',{action:'list'})).backups;assert.equal(kept.find(x=>x.backup_id===id).pinned,true);assert.equal((await b.use('workspace_backup',{action:'pin',backup_id:id,pinned:false})).pinned_total,0);await b.use('workspace_backup',{action:'pin',backup_id:id});
 const plan=await b.use('workspace_restore',{backup_id:id,list:true});assert.deepEqual([plan.missing_paths,plan.changed_paths],[['b.txt'],['a.txt']]);await b.use('workspace_restore',{backup_id:id,to:'old',paths:['*.txt'],exclude:['b.txt'],confirm:true});assert.equal(b.text('old/a.txt')+b.text('old/d/c.txt'),'a1c1');assert.equal(b.has('old/b.txt')||b.has('b.txt'),false);
 const newer=await b.use('workspace_restore',{backup_id:id,keep_newer:true,confirm:true});assert.deepEqual(newer.kept_newer,['a.txt']);assert.equal(b.text('a.txt'),'a2');assert.equal(b.text('b.txt'),'b1');
 const extra=await b.use('workspace_restore',{backup_id:id,trash_extra:true});assert.equal(extra.extra,3);const done=await b.use('workspace_restore',{backup_id:id,trash_extra:true,confirm:true});assert.equal(done.trashed,3);assert.equal(b.text('a.txt'),'a1');assert.equal(b.has('new.txt'),false);assert.ok(b.has('big.iso'),'what the backup left out on purpose stays');await b.use('undo');assert.equal(b.text('new.txt'),'n');
 await b.fails('workspace_restore',{backup_id:id,to:'../out'},/./);await b.fails('workspace_restore',{backup_id:id,paths:['nothing']},/nothing_in_the_backup_matches/);
});
test('mizan_new_environment: carry, exclude, files, from_backup, keep_vars, dry_run',unix,async t=>{
 const b=account(t,{shell});b.put('src/a.js','a');b.put('src/b.css','b');b.put('c.txt','c');await b.use('add_var',{name:'V',value:'1'});const backup=(await b.use('workspace_backup')).backup_id;
 const plan=await b.use('new_environment',{carry:['src'],exclude:['*.css'],files:{'notes/n.md':'n'},dry_run:true});assert.deepEqual([plan.files,plan.new_files,plan.variables_to_clear],[1,['notes/n.md'],1]);assert.ok(b.has('c.txt'));
 const made=await b.use('new_environment',{label:'two',carry:['src'],exclude:['*.css'],files:{'notes/n.md':'n'},keep_vars:true});assert.deepEqual([b.has('src/a.js'),b.has('src/b.css'),b.has('c.txt'),b.text('notes/n.md')],[true,false,false,'n']);assert.deepEqual(await b.use('list_vars'),['V']);
 await b.fails('new_environment',{files:{'../x':'x'}},/./);await b.fails('new_environment',{files:{a:'1','a/b':'2'}},/files_do_not_fit_together/);await b.fails('new_environment',{files:{a:1}},/files_must_map/);assert.equal((await b.use('workspace',{action:'current'})).environment,made.environment);
 await b.use('new_environment',{from_backup:backup});assert.equal(b.text('c.txt')+b.text('src/b.css'),'cb');assert.deepEqual(await b.use('list_vars'),[]);
 assert.equal((await b.use('workspace',{action:'compare',environment:'base'})).differences.length,0);
});
test('mizan_stop: dry_run, keep_vars, keep_jobs, backup, revoke_shares, note',unix,async t=>{
 const b=bench(t,{shell}),end={title:'Done',reason:'finished'};b.put('a.txt','a');await b.use('add_var',{name:'V',value:'1'});await b.use('shell',{argv:['sleep','30'],background:true});await b.use('share',{path:'a.txt'});
 const plan=await b.use('stop',{...end,dry_run:true,revoke_shares:true});assert.deepEqual([plan.variables,plan.background_jobs,plan.shares],[1,1,1]);assert.equal((await b.use('jobs')).length,1);
 const first=await b.use('stop',{...end,keep_vars:true,keep_jobs:true,backup:true,note:'went well'});assert.match(first.backup_id,/^[a-f0-9]{32}$/);assert.deepEqual(await b.use('list_vars'),['V']);assert.equal((await b.use('jobs'))[0].status,'running');assert.deepEqual((await b.use('memory',{action:'list',tags:['stop']})).notes.map(x=>x.text),['went well']);
 const last=await b.use('stop',{...end,revoke_shares:true});assert.deepEqual([last.shares_revoked,last.variables_cleared],[1,1]);assert.equal((await b.use('jobs')).length,0);
});
test('mizan_memory: update, tags, pin, expires_days, since, export; clear forgets everything',async t=>{
 const b=bench(t),add=async(text,more={})=>(await b.use('memory',{action:'add',text,...more})).id,texts=async args=>(await b.use('memory',{action:'list',...args})).notes.map(x=>x.text);const one=await add('one',{tags:['Work','x'],pin:true}),two=await add('two',{tags:['work']});await add('three',{expires_days:1});
 assert.deepEqual(await texts({}),['one','three','two']);assert.deepEqual(await texts({tags:['work']}),['one','two']);assert.deepEqual(await texts({since:'1h',tags:['x']}),['one']);
 await b.use('memory',{action:'update',id:two,text:'2',tags:[' '],pin:true});await b.use('memory',{action:'update',id:one,pin:false});assert.deepEqual(await texts({}),['2','three','one']);await b.fails('memory',{action:'update',id:one},/nothing_to_update/);
 assert.equal((await b.use('memory',{action:'export',path:'notes.md'})).notes,3);assert.match(b.text('notes.md'),/^## .*\(pinned\)\n\n2\n/);await b.fails('memory',{action:'search'},/query_required/);
 const rows=JSON.parse(fs.readFileSync(b.engine.memoryFile));rows.find(x=>x.text==='three').expires=new Date(0).toISOString();fs.writeFileSync(b.engine.memoryFile,JSON.stringify(rows));assert.deepEqual(await texts({}),['2','one']);await b.fails('memory',{action:'clear'},/confirm/);await b.use('memory',{action:'clear',confirm:true});assert.deepEqual(await texts({}),[]);
});
test('mizan_schedule: every_seconds with times, until, save_to, run, note, wait_seconds',async t=>{
 const b=bench(t);b.put('a.txt','x');const make=args=>b.use('schedule',{action:'create',tool:'mizan_read',arguments:{path:'a.txt'},...args}),get=(id,wait_seconds=0)=>b.use('schedule',{action:'get',id,wait_seconds});
 const one=(await make({delay_seconds:1,note:'once'})).id,done=await get(one,10);assert.deepEqual([done.status,done.note,done.runs],['completed','once',1]);assert.match(done.result,/^x/);
 const two=(await make({every_seconds:5,times:2,until:'READY',save_to:'last.txt'})).id;assert.equal((await b.use('schedule',{action:'run',id:two})).status,'pending');assert.match(b.text('last.txt'),/^x/);b.put('a.txt','READY');const found=await b.use('schedule',{action:'run',id:two});assert.deepEqual([found.status,found.found,found.runs],['completed',true,2]);
 const three=(await make({every_seconds:60})).id;assert.equal((await b.use('schedule',{action:'cancel',id:three})).status,'cancelled');await b.fails('schedule',{action:'run',id:three},/it is cancelled/);
 await b.fails('schedule',{action:'create',tool:'mizan_write',delay_seconds:1},/read_only/);await b.fails('schedule',{action:'create',tool:'mizan_list',delay_seconds:1,save_to:'../out.txt'},/outside|escape|root/);await b.fails('schedule',{action:'create',tool:'mizan_read',arguments:{wrong:1},delay_seconds:1},/unknown_property/);await b.fails('schedule',{action:'create',tool:'mizan_list'},/delay_out_of_range/);await b.fails('schedule',{action:'create',tool:'mizan_list',delay_seconds:1,until:'x'},/every_seconds_required/);assert.equal((await b.use('schedule',{action:'create',tool:'mizan_trash_list',delay_seconds:9})).status,'pending');
});
test('mizan_share: paths, max_downloads, inline, note, extend, revoke_all; the options survive a restart',async t=>{
 let now=Date.now();const directory=folder(t),store=new ShareStore(()=>now,directory),b=bench(t,{},{shares:store,shareOwner:'o',shareBaseUrl:'https://x'});b.put('a.txt','hello');b.put('b.html','<b>x</b>');b.put('c.png','png');const urls=async args=>(await b.engine.call('mizan_share',args)).content.map(x=>JSON.parse(x.text));
 const [first,second]=await urls({paths:['a.txt','c.png'],note:'two files',max_downloads:2,inline:true});assert.deepEqual([first.note,first.max_downloads,second.name],['two files',2,'c.png']);await b.fails('share',{paths:['a.txt','b.html'],inline:true},/inline_shows_only/);assert.equal((await b.use('share',{action:'list'})).shares.length,2);
 const get=(shares,id,method='GET')=>{const res=respond();shares.download({method},res,`/share/${id}`);return res.seen;};const shown=get(store,first.id);assert.equal(shown.headers['content-type'],'text/plain; charset=utf-8');assert.match(shown.headers['content-disposition'],/^inline/);assert.match(shown.headers['content-security-policy'],/sandbox/);
 const again=new ShareStore(()=>now,directory);assert.equal(again.list('o').find(x=>x.id===first.id).downloads,1);assert.equal(get(again,first.id,'HEAD').status,200);assert.equal(get(again,first.id).status,200);assert.equal(get(again,first.id).status,404);assert.equal(get(new ShareStore(()=>now,directory),first.id).status,404);
 now+=9*60_000;await b.use('share',{action:'extend',id:second.id,ttl_minutes:20});now+=15*60_000;assert.equal((await b.use('share',{action:'list'})).shares.length,1);assert.equal((await b.use('share',{action:'revoke_all'})).revoked,1);assert.equal(get(store,second.id).status,404);
 const plain=(await urls({path:'b.html'}))[0];assert.equal(get(store,plain.id).headers['content-type'],'application/octet-stream');
});
const form=(store,id,pairs)=>{store.submit(id,new URLSearchParams(pairs));};
test('mizan_ask: yes_no, min_choices, max_choices, default, skippable, ttl_minutes; long questions say what to do',async t=>{
 const inputs=new InputStore(),b=bench(t,{},{inputs,inputOwner:'o',inputBaseUrl:'https://x'}),ask=async args=>(await b.use('ask',args)).request_id,page=async(id,method='GET',body='')=>{const res=respond();await inputs.handle({method,headers:{'content-type':'application/x-www-form-urlencoded'},socket:{},iterator:async function*(){yield Buffer.from(body);}},res,`/ui/input/${id}`,'https://x');return res.seen;};
 const yes=await ask({question:'Sure?',yes_no:true,default:'yes',ttl_minutes:2});assert.match((await page(yes)).body,/value="yes" checked/);form(inputs,yes,[['selected','no']]);const answer=await b.use('ask',{request_id:yes});assert.deepEqual([answer.selected,answer.expires_in_s<=120],[['no'],true]);
 const many=await ask({question:'Which?',options:['a','b','c'],min_choices:2,max_choices:2});assert.match((await page(many)).body,/Choose 2 to 2|checkbox/);assert.throws(()=>form(inputs,many,[['selected','a']]),/choose_at_least_2/);assert.throws(()=>form(inputs,many,[['selected','a'],['selected','b'],['selected','c']]),/choose_at_most_2/);form(inputs,many,[['selected','a'],['selected','c']]);
 const skip=await ask({question:'Name?',skippable:true,default:'Ada'});assert.match((await page(skip)).body,/value="Ada"[\s\S]*value="skip"/);assert.equal((await page(skip,'POST','_action=skip')).status,200);assert.equal((await b.use('ask',{request_id:skip})).status,'skipped');
 await b.fails('ask',{question:'q'.repeat(201)},/title_too_long: at most 200/);await b.fails('ask',{question:'?',options:['a','b'],min_choices:3},/min_choices_does_not_fit/);await b.fails('ask',{question:'?',options:['a','b'],default:'c'},/default_is_not_an_option/);await b.fails('ask',{question:'?',yes_no:true,options:['a','b']},/choose_one_of/);
});
test('mizan_user_input: default, placeholder, help, min and max, pattern, to_vars, submit_label',unix,async t=>{
 const inputs=new InputStore(),b=bench(t,{shell},{inputs,inputOwner:'o',inputBaseUrl:'https://x'});const id=(await b.use('user_input',{title:'Server',submit_label:'Send it',fields:[{name:'port',title:'Port',kind:'number',min:1,max:9999,default:'80'},{name:'host',title:'Host',pattern:'*.example.com',placeholder:'www.example.com',help:'Without https'},{name:'key',title:'Key',secret:true}]})).request_id;
 const html=inputs.render(inputs.get('o',id));for(const part of [/Send it/,/placeholder="www\.example\.com"/,/Without https/,/value="80"/,/min="1"/])assert.match(html,part);
 assert.throws(()=>form(inputs,id,[['field_port','10000'],['field_host','a.example.com'],['field_key','abcd']]),/number_must_be_at_most_9999/);assert.throws(()=>form(inputs,id,[['field_host','other.org'],['field_key','abcd']]),/must_look_like/);form(inputs,id,[['field_port',''],['field_host','a.example.com'],['field_key','s3cret-key']]);
 const got=await b.use('user_input',{request_id:id,to_vars:true});assert.deepEqual(got.variables,['PORT','HOST']);assert.equal(got.values.key,null);assert.doesNotMatch(JSON.stringify(got),/s3cret/);
 assert.equal((await b.use('shell',{argv:['sh','-c','echo $PORT $HOST $MIZAN_USER_INPUT_KEY'],inherit_vars:['PORT','HOST'],inherit_user_input:true})).stdout,'80 a.example.com [redacted:MIZAN_USER_INPUT]\n');
 const one=(await b.use('user_input',{title:'Word',min:3,max:5,kind:'string'})).request_id;assert.throws(()=>form(inputs,one,[['field_value','ab']]),/length_must_be_at_least_3/);form(inputs,one,[['field_value','abcd']]);assert.equal((await b.use('user_input',{request_id:one})).value,'abcd');await b.fails('user_input',{title:'x',min:5,max:2},/min_is_above_max/);
});
test('after untrusted content only looking is allowed, with every tool alike',async t=>{
 const b=bench(t,{guard:{mode:'external'}});b.put('a.txt','a');const id=(await b.use('workspace_backup')).backup_id;await b.use('memory',{action:'add',text:'n'});b.engine.taints.set('local','external');
 for(const [name,args] of [['memory',{action:'list'}],['memory',{action:'search',query:'n'}],['workspace_backup',{action:'list'}],['workspace_backup',{action:'read',backup_id:id,path:'a.txt'}],['share',{action:'list'}],['undo',{list:true}],['schedule',{action:'list'}],['stop',{title:'t',reason:'r',dry_run:true}]])await b.use(name,args);
 for(const [name,args] of [['memory',{action:'export',path:'x.md'}],['memory',{action:'add',text:'x'}],['workspace_backup',{}],['workspace_backup',{action:'pin',backup_id:id}],['share',{path:'a.txt'}],['undo',{}],['mkdir',{path:'d'}],['schedule',{action:'create',tool:'mizan_list',delay_seconds:1,save_to:'x'}],['stop',{title:'t',reason:'r',note:'x'}]])await b.fails(name,args,/locked_after_untrusted_content/);
});
