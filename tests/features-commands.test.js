// Every option that 0.11.0 added to variables, programs and background commands, at least once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {bench} from './helpers.js';

const shell={shell:{enabled:true,allowCommands:['*'],envAllow:['PATH']}},unix={skip:process.platform==='win32'};
const node=code=>['node','-e',code];

test('mizan_add_var: vars, append, from_file, random, ttl_seconds, note',unix,async t=>{
 const b=bench(t,shell);assert.deepEqual((await b.use('add_var',{vars:{one:'1',TWO:'2'}})).names,['ONE','TWO']);await b.fails('add_var',{vars:{THREE:'3',ONE:'9'}},/variable_exists: ONE/);assert.deepEqual(await b.use('list_vars'),['ONE','TWO']);
 await b.use('add_var',{name:'ONE',value:'+',append:true});b.put('v.txt','from a file\n');await b.use('add_var',{name:'FILE',from_file:'v.txt'});await b.use('add_var',{name:'RND',random:20,note:'for the test'});
 const seen=await b.use('shell',{argv:node('process.stdout.write([process.env.ONE,process.env.FILE,process.env.RND.length,process.env.RND].join("|"))'),inherit_vars:['ONE','FILE','RND']});assert.equal(seen.stdout,'1+|from a file|20|[redacted:random variable]');
 await b.use('add_var',{name:'SHORT',value:'x',ttl_seconds:1});assert.ok((await b.use('list_vars')).includes('SHORT'));await new Promise(done=>setTimeout(done,1050));assert.equal((await b.use('list_vars')).includes('SHORT'),false);
 await b.fails('add_var',{name:'X'},/value_required/);await b.fails('add_var',{name:'X',value:'a',random:8},/choose_one_of: value, random/);await b.fails('add_var',{name:'X',value:'a'.repeat(5000)},/variable_too_large/);
});
test('mizan_list_vars: query, details, hash, check, format, sort; mizan_delete_var: names, pattern, all, older_than_minutes, must_exist, dry_run',unix,async t=>{
 const b=bench(t,shell);await b.use('add_var',{name:'TEST_B',value:'b',note:'a\nnote'});await new Promise(done=>setTimeout(done,5));await b.use('add_var',{name:'TEST_A',value:'aa'});await b.use('add_var',{name:'OTHER',random:8});
 assert.deepEqual(await b.use('list_vars',{query:'test'}),['TEST_A','TEST_B']);assert.equal((await b.use('list_vars',{sort:'newest'})).at(-1),'TEST_B');assert.deepEqual(await b.use('list_vars',{check:['test_a','NONE']}),{present:['TEST_A'],missing:['NONE']});assert.equal(await b.use('list_vars',{format:'env',query:'TEST_B'}),'# a note\nTEST_B=');
 const rows=(await b.use('list_vars',{details:true,hash:true})).variables;assert.equal(rows.find(x=>x.name==='TEST_A').characters,2);assert.match(rows.find(x=>x.name==='TEST_A').sha256,/^[a-f0-9]{12}$/);assert.equal(rows.find(x=>x.name==='OTHER').sha256,undefined);assert.doesNotMatch(JSON.stringify(rows),/"aa"/);
 assert.deepEqual((await b.use('delete_var',{pattern:'test_*',dry_run:true})).would_delete,['TEST_B','TEST_A']);await b.fails('delete_var',{names:['TEST_A','NONE'],must_exist:true},/variable_not_found: NONE/);assert.deepEqual(await b.use('delete_var',{names:['TEST_A','NONE']}),{deleted:['TEST_A'],missing:['NONE']});
 assert.deepEqual((await b.use('delete_var',{older_than_minutes:1})).deleted,[]);assert.deepEqual((await b.use('delete_var',{pattern:'TEST_*'})).deleted,['TEST_B']);assert.deepEqual((await b.use('delete_var',{all:true})).deleted,['OTHER']);assert.deepEqual(await b.use('delete_var',{name:'NONE'}),{deleted:false,name:'NONE'});await b.fails('delete_var',{},/name_required/);
});
test('mizan_shell: stdin, env, grep, keep, merge_stderr, save_output',unix,async t=>{
 const b=bench(t,shell);assert.equal((await b.use('shell',{argv:['sh','-c','cat; printf %s "$GREETING"'],stdin:'in ',env:{GREETING:'merhaba'}})).stdout,'in merhaba');await b.fails('shell',{argv:['true'],env:{LD_PRELOAD:'x'}},/variable/);await b.fails('shell',{argv:['true'],env:{A:1}},/invalid_variable_value: A/);
 assert.equal((await b.use('shell',{argv:['sh','-c','seq 1 2000; echo ERR >&2'],grep:'199'})).stdout.split('\n').filter(Boolean).length,12);
 const long=['sh','-c','seq 1 20000'],end=(await b.use('shell',{argv:long,keep:'end',max_output_bytes:2000})).stdout,start=(await b.use('shell',{argv:long,keep:'start',max_output_bytes:2000})).stdout;assert.match(end,/20000\n?$/);assert.doesNotMatch(end,/^1\n2\n/);assert.match(start,/^1\n2\n/);assert.doesNotMatch(start,/20000/);
 const merged=await b.use('shell',{argv:['sh','-c','echo out; sleep 0.1; echo err >&2; sleep 0.1; echo out2'],merge_stderr:true});assert.equal(merged.stdout,'out\nerr\nout2\n');assert.equal(merged.stderr,undefined);
 const saved=await b.use('shell',{argv:long,max_output_bytes:200,save_output:'all.txt'});assert.equal(saved.saved.path,'all.txt');assert.equal(b.text('all.txt').split('\n').length,20001);await b.use('undo');assert.equal(b.has('all.txt'),false);
});
test('mizan_jobs: wait_seconds, until, new_only, grep, signal, clear',unix,async t=>{
 const b=bench(t,shell),job=async(code,extra={})=>(await b.use('shell',{argv:['sh','-c',code],background:true,...extra})).job_id;
 const one=await job('echo first; sleep 0.4; echo ready; sleep 30');const found=await b.use('jobs',{action:'get',job_id:one,wait_seconds:10,until:'ready'});assert.equal(found.found,true);assert.equal(found.status,'running');
 assert.equal((await b.use('jobs',{action:'get',job_id:one,new_only:true})).stdout,'first\nready\n');assert.equal((await b.use('jobs',{action:'get',job_id:one,new_only:true})).stdout,'');assert.equal((await b.use('jobs',{action:'get',job_id:one,grep:'READY'})).stdout,'ready');
 const two=await job('trap "echo stopped; exit 7" TERM; echo up; while :; do sleep 0.05; done');await b.use('jobs',{action:'get',job_id:two,wait_seconds:5,until:'up'});await b.use('jobs',{action:'signal',job_id:two,signal:'SIGTERM'});const ended=await b.use('jobs',{action:'get',job_id:two,wait_seconds:10});assert.deepEqual([ended.exit_code,ended.status],[7,'exited']);assert.match(ended.stdout,/stopped/);assert.ok(ended.ended_at);await b.fails('jobs',{action:'signal',job_id:two},/job_not_running: it is exited/);
 assert.deepEqual(await b.use('jobs',{action:'clear'}),{cleared:1,running:1});assert.equal((await b.use('jobs',{action:'kill',job_id:one})).status,'killed');assert.equal((await b.use('jobs')).length,1);assert.equal((await b.use('jobs',{action:'clear'})).cleared,1);
});
test('a program that does not exist gives a clear error, also in the background',unix,async t=>{
 const b=bench(t,shell);await b.fails('shell',{argv:['no-such-program-x']},/command_not_found: no-such-program-x/);const id=(await b.use('shell',{argv:['no-such-program-x'],background:true})).job_id,row=await b.use('jobs',{action:'get',job_id:id,wait_seconds:5});assert.equal(row.status,'failed');assert.match(row.error,/command_not_found/);
 await b.use('jobs',{action:'kill',job_id:id});assert.equal((await b.use('jobs')).length,1);assert.equal(b.engine.shellActive,0);assert.ok(fs.existsSync(b.root));
});
