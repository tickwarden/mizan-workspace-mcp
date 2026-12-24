import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {chooseFolder,randomPassword} from '../src/serve.js';
import {download,openTunnel,askNameServer,nameFinder,reachable,knownHere} from '../src/tunnel.js';
import dgram from 'node:dgram';

const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url)),source=name=>JSON.stringify(new URL(`../src/${name}`,import.meta.url).href);
const freePort=async()=>{const s=net.createServer().listen(0,'127.0.0.1');await once(s,'listening');const{port}=s.address();s.close();await once(s,'close');return port;};
const temp=t=>{const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mizan-serve-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
/** The real command in an empty home. `tunnel` is a script that stands in for cloudflared. */
function computer(t,{tunnel='echo "INF https://quiet-test-name.trycloudflare.com" >&2; exec sleep 60'}={}){
 const home=temp(t),project=path.join(home,'project'),bin=path.join(home,'bin');fs.mkdirSync(project);fs.mkdirSync(bin);fs.writeFileSync(path.join(bin,'cloudflared'),`#!/bin/sh\n[ "$1" = --version ] && exit 0\n${tunnel}\n`,{mode:0o755});
 const env={PATH:`${bin}:${process.env.PATH}`,HOME:home,USERPROFILE:home};
 const start=(args,extra={},cwd=project)=>{
  const child=spawn(process.execPath,Array.isArray(args)?[cli,...args]:['--input-type=module','-e',args],{cwd,env:{...env,...extra},stdio:['pipe','pipe','pipe']}),run={child,text:'',done:once(child,'exit').then(([code])=>code)};
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{run.text+=chunk;});
  run.until=async(pattern,ms=10_000)=>{for(const end=Date.now()+ms;Date.now()<end;await new Promise(done=>setTimeout(done,30))){const match=pattern.exec(run.text);if(match)return match;if(child.exitCode!==null)break;}throw new Error(`not seen: ${pattern}\n${run.text}`);};
  t.after(()=>{child.kill('SIGKILL');});return run;
 };
 const run=async(args,input,extra)=>{const r=start(args,extra);r.child.stdin.end(input);return{code:await r.done,text:r.text};};
 /** `serve --tunnel`, with a stand-in for the question whether the address works. */
 const tunnelled=(port,works,findsName='async()=>true',policy={})=>start(`import{serveHttp}from ${source('serve.js')};import{validatePolicy}from ${source('policy.js')};process.exitCode=await serveHttp(validatePolicy(${JSON.stringify({profile:'open',roots:[project],oauth:{localAccounts:true},session:{isolateWorkspaces:false},admin:{host:'127.0.0.1',port},...policy})}),{stateDir:${JSON.stringify(path.join(home,'.mizan'))},tunnel:true,waitReachable:${works},findsName:${findsName}});`,{MIZAN_STATE_DIR:path.join(home,'.mizan')});
 return{home,project,start,run,tunnelled,config:path.join(home,'.mizan','config.json')};
}
/** Registers, signs in with a password and calls a tool, as Claude or ChatGPT would. */
async function connect(base,user,password){
 const redirect='http://localhost:5555/cb',verifier=crypto.randomBytes(32).toString('base64url'),json=(route,body,headers={})=>fetch(base+route,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',...headers},body:JSON.stringify(body)}),form=(route,body,headers={})=>fetch(base+route,{method:'POST',redirect:'manual',headers,body:new URLSearchParams(body)});
 const {client_id}=await(await json('/register',{redirect_uris:[redirect]})).json();
 const page=await fetch(`${base}/oauth/authorize?`+new URLSearchParams({client_id,redirect_uri:redirect,response_type:'code',code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}));
 const signed=await form('/oauth/local',{flow:/name="flow" value="([^"]+)"/.exec(await page.text())[1],user,password},{cookie:page.headers.get('set-cookie').split(';')[0]});
 if(signed.status!==302&&signed.status!==303)return{status:signed.status};
 const {access_token}=await(await form('/token',{grant_type:'authorization_code',client_id,redirect_uri:redirect,code:new URL(signed.headers.get('location')).searchParams.get('code'),code_verifier:verifier})).json(),auth={authorization:`Bearer ${access_token}`};
 const opened=await json('/mcp',{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}}},auth),session=opened.headers.get('mcp-session-id');
 assert.equal(opened.status,200);await json('/mcp',{jsonrpc:'2.0',method:'notifications/initialized'},{...auth,...(session?{'mcp-session-id':session}:{})});
 return{status:200,call:async(name,args)=>{const text=await(await json('/mcp',{jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args}},{...auth,...(session?{'mcp-session-id':session}:{})})).text();return JSON.parse(text.replace(/^[\s\S]*?data: /,'')).result;}};
}

test('one command on a new computer: "mizan serve -http" gives a working, signed-in server in the current folder',async t=>{
 const pc=computer(t),port=await freePort();
 // The default port may be taken where the tests run, so only the port is changed. Everything else is the first start.
 const first=pc.start(['serve','-http','--local']);await Promise.race([first.until(/State:/),first.done]);first.child.kill('SIGTERM');await first.done;
 assert.equal(JSON.parse(fs.readFileSync(pc.config,'utf8')).roots[0],pc.project);assert.equal(fs.statSync(pc.config).mode&0o777,0o600);
 fs.rmSync(path.join(pc.home,'.mizan','local-accounts.json'),{force:true});assert.equal((await pc.run(['policy','set','admin.port',String(port)])).code,0);
 const run=pc.start(['serve','-http','--local']),password=(await run.until(/Password\s+(\S+)/))[1];await run.until(/State:/);
 const base=`http://127.0.0.1:${port}`,client=await connect(base,'owner',password);assert.equal(client.status,200);
 assert.equal((await client.call('mizan_write',{path:'hello.txt',content:'from Claude'})).isError,undefined);assert.equal(fs.readFileSync(path.join(pc.project,'hello.txt'),'utf8'),'from Claude');
 assert.match((await client.call('mizan_shell',{argv:['cat','hello.txt']})).content[0].text,/from Claude/);
 assert.notEqual((await connect(base,'owner','wrong-password-123')).status,200);
 run.child.kill('SIGTERM');assert.equal(await run.done,0);
 const again=pc.start(['serve','--http','--local']);await again.until(/State:/);assert.doesNotMatch(again.text,/Password/);assert.match(again.text,/account reset/);assert.equal((await connect(base,'owner',password)).status,200);
});
test('the public address is announced and accepted; a closed tunnel is opened again',{skip:process.platform==='win32'},async t=>{
 const pc=computer(t,{tunnel:'n=$(cat "$HOME/n" 2>/dev/null || echo 0); echo $((n+1)) > "$HOME/n"; echo "INF https://name-$n.trycloudflare.com" >&2; [ $n = 0 ] && exec sleep 1; exec sleep 60'}),port=await freePort();
 const run=pc.tunnelled(port,'async()=>true');await run.until(/https:\/\/name-0\.trycloudflare\.com\/mcp/,30_000);await run.until(/The public address closed/,30_000);await run.until(/https:\/\/name-1\.trycloudflare\.com\/mcp/,30_000);
 const meta=await new Promise((done,fail)=>http.get({host:'127.0.0.1',port,path:'/.well-known/oauth-authorization-server',headers:{host:'name-1.trycloudflare.com'}},async res=>{let text='';for await(const chunk of res)text+=chunk;done(JSON.parse(text));}).on('error',fail));assert.equal(meta.issuer.replace(/\/$/,''),'https://name-1.trycloudflare.com');
 assert.equal(run.text.match(/Password/g).length,1);assert.match(run.text,/Or +https:\/\/name-0\.trycloudflare\.com\/lc\/[\w-]{32} /);assert.doesNotMatch(run.text,/name-1\.trycloudflare\.com\/lc|WAIT|NOTE/);assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status,200);run.child.kill('SIGINT');assert.equal(await run.done,0);
});
test('an address is shown only once it works; one that never answers is replaced',{skip:process.platform==='win32'},async t=>{
 const count='n=$(cat "$HOME/n" 2>/dev/null || echo 0); echo $((n+1)) > "$HOME/n"; echo "$@" >> "$HOME/args"; echo "INF https://name-$n.trycloudflare.com" >&2; exec sleep 60',pc=computer(t,{tunnel:count}),port=await freePort();
 const run=pc.tunnelled(port,'async url=>{await new Promise(done=>setTimeout(done,300));return url.includes("name-1");}','async()=>false');await run.until(/Waiting until Cloudflare/);assert.doesNotMatch(run.text,/name-0/);await run.until(/https:\/\/name-1\.trycloudflare\.com\/mcp/);assert.match(run.text,/does not answer\. Asking for another one/);assert.doesNotMatch(run.text,/name-0|WAIT/);assert.match(run.text,/NOTE: the address works, but the DNS server of this computer/);
 const args=fs.readFileSync(path.join(pc.home,'args'),'utf8').trim().split('\n').filter(x=>x!=='--version');assert.doesNotMatch(args[0],/http2/);assert.match(args[1],/--protocol http2/);run.child.kill('SIGTERM');assert.equal(await run.done,0);
 const never=computer(t,{tunnel:count}),shown=never.tunnelled(await freePort(),'async(url,ms)=>ms>1e6');await shown.until(/WAIT: the address does not work yet/);assert.match(shown.text,/name-2\.trycloudflare\.com\/mcp/);await shown.until(/The address works now: https:\/\/name-2/);
});
test('a new name is looked up at the servers that are responsible for it, without leaving a trace elsewhere',async t=>{
 const server=dgram.createSocket('udp4'),asked=[];let flags=0x84,code=3,answers=[];server.on('message',(m,from)=>{asked.push(m);const head=Buffer.from(m.subarray(0,12));head[2]=flags;head[3]=code;head.writeUInt16BE(answers.length,6);server.send(Buffer.concat([head,m.subarray(12),...answers]),from.port,from.address);});server.bind(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
 const port=server.address().port,ask=()=>askNameServer('127.0.0.1','a-b.trycloudflare.com',{port,timeoutMs:300}),record=(type,data)=>Buffer.concat([Buffer.from([0xc0,12,0,type,0,1,0,0,1,44,0,data.length]),Buffer.from(data)]);
 assert.equal(await ask(),null);assert.equal(asked[0][2]&1,0,'no recursion is asked for');code=0;assert.equal(await ask(),null);answers=[record(5,[1,97,0]),record(1,[104,16,1,2])];assert.equal(await ask(),'104.16.1.2');flags=0x80;await assert.rejects(ask(),/responsible/);flags=0x84;code=5;await assert.rejects(ask(),/responsible/);server.removeAllListeners('message');await assert.rejects(ask(),/no answer/);
});
test('waiting for the address: name first, then the answer; a silent network ends in time',async()=>{
 const steps=[],find=async()=>{steps.push('find');return steps.length>2?'104.16.1.2':null;},check=async(url,address)=>{steps.push(address);if(steps.length<6)throw new Error('530');return 200;};
 assert.equal(await reachable('https://a.trycloudflare.com',5000,()=>true,{find,check,everyMs:1}),true);assert.deepEqual(steps,['find','find','find','104.16.1.2','104.16.1.2','104.16.1.2']);
 assert.equal(await reachable('https://a.trycloudflare.com',30,()=>true,{find:async()=>{throw new Error('blocked');},check,everyMs:5}),false);assert.equal(await reachable('https://a.trycloudflare.com',5000,()=>false),false);
 assert.equal(await knownHere('https://a.trycloudflare.com',{tries:2,everyMs:1,lookup:async()=>{throw new Error('ENOTFOUND');}}),false);assert.equal(await knownHere('https://a.trycloudflare.com',{tries:1,lookup:async()=>({address:'0.0.0.0'})}),false);assert.equal(await knownHere('https://a.trycloudflare.com',{lookup:async()=>({address:'104.16.1.2'})}),true);
 let now=0;const quiet=nameFinder({now:()=>now,ask:async()=>{throw new Error('blocked');}});assert.equal(await quiet('a.trycloudflare.com'),null);
});
test('without a tunnel the server keeps running locally and says why',{skip:process.platform==='win32'},async t=>{
 const pc=computer(t,{tunnel:'echo "2026 ERR failed to reach the service" >&2; exit 1'}),port=await freePort();await pc.run(['init']);await pc.run(['policy','set','admin.port',String(port)]);
 const run=pc.start(['serve','--http','--tunnel']);await run.until(/No public address:.*failed to reach the service/);await run.until(/State:/);assert.match(run.text,/Password/);assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status,200);run.child.kill('SIGTERM');assert.equal(await run.done,0);
});
test('a public address opens only with --tunnel, whatever an older policy says; --local and --tunnel need no --http',{skip:process.platform==='win32'},async t=>{
 const pc=computer(t,{tunnel:'touch "$HOME/opened"; echo "INF https://quiet-test-name.trycloudflare.com" >&2; exec sleep 60'}),port=await freePort(),opened=path.join(pc.home,'opened');
 // What 0.8.0 and 0.9.0 wrote on the first start.
 fs.mkdirSync(path.dirname(pc.config));fs.writeFileSync(pc.config,JSON.stringify({profile:'open',roots:[pc.project],oauth:{localAccounts:true,signup:'invite'},session:{isolateWorkspaces:false},admin:{host:'127.0.0.1',port,tunnel:true}}));
 for(const args of [['serve','--http'],['serve','--local'],['serve','-local'],['serve','--http','--local'],['admin']]){
  const run=pc.start(args);await run.until(/State:/);assert.match(run.text,new RegExp(`Address +http://127\\.0\\.0\\.1:${port}/mcp`),args.join(' '));assert.match(run.text,/serve --http --tunnel/);assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status,200);run.child.kill('SIGTERM');assert.equal(await run.done,0);
 }
 assert.equal(fs.existsSync(opened),false);
 const run=pc.start(['serve','--tunnel']);await run.until(/Opening a public address/);for(let i=0;i<100&&!fs.existsSync(opened);i++)await new Promise(done=>setTimeout(done,50));assert.equal(fs.existsSync(opened),true);run.child.kill('SIGTERM');await run.done;
 assert.match((await pc.run(['check'])).text,/admin\.tunnel is ignored/);assert.match((await pc.run(['policy','set','admin.tunnel','true'])).text,/opens only with: .*serve --http --tunnel/);
});
test('the first start writes no public address into the policy, also without sign-in settings',{skip:process.platform==='win32'},async t=>{
 const pc=computer(t),port=await freePort();const first=pc.start(['serve','--http']);await Promise.race([first.until(/State:/),first.done]);first.child.kill('SIGTERM');await first.done;assert.doesNotMatch(first.text,/Opening/);assert.equal(JSON.parse(fs.readFileSync(pc.config,'utf8')).admin.tunnel,undefined);
 fs.rmSync(path.join(pc.home,'.mizan'),{recursive:true});await pc.run(['init']);await pc.run(['policy','set','admin.port',String(port)]);const plain=pc.start(['serve','--http']);await plain.until(/State:/);assert.doesNotMatch(plain.text,/Opening/);plain.child.kill('SIGTERM');await plain.done;
});
test('--local wins over an address for other computers',async t=>{
 const pc=computer(t),port=await freePort();await pc.run(['init']);await pc.run(['policy','set','admin.port',String(port)]);await pc.run(['policy','set','admin.host','"0.0.0.0"']);
 const run=pc.start(['serve','--local'],{MIZAN_PUBLIC_URL:'https://mcp.example.com'});await run.until(/State:/);assert.match(run.text,/not used: admin\.host 0\.0\.0\.0, MIZAN_PUBLIC_URL/);assert.match(run.text,/Address +http:\/\/127\.0\.0\.1/);
 const outside=Object.values(os.networkInterfaces()).flat().find(x=>x.family==='IPv4'&&!x.internal)?.address;if(outside)await assert.rejects(fetch(`http://${outside}:${port}/healthz`));
 run.child.kill('SIGTERM');await run.done;
});
test('every command uses the policy that the first start wrote',async t=>{
 const pc=computer(t);await pc.run(['init']);await pc.run(['policy','set','fs.maxEntries','777']);
 assert.equal(JSON.parse((await pc.run(['config','show'])).text).fs.maxEntries,777);assert.equal((await pc.run(['check'])).code,0);assert.equal((await pc.run(['doctor'])).code,0);
 const text=(await pc.run(['policy','set','admin.port','no'])).text;assert.match(text,/must be JSON/);
 const added=await pc.run(['account','add','ada'],'a-long-password-1\n');assert.equal(added.code,0,added.text);const reset=await pc.run(['account','reset','ada']);assert.equal(reset.code,0,reset.text);assert.match(reset.text,/New password for ada: \S{16,}/);
});
test('missing policy, busy port and wrong options give a clear message',async t=>{
 const pc=computer(t);assert.match((await pc.run(['policy','set','admin.port','1'])).text,/there is no policy at .*serve --http/);
 for(const args of [['serve','--http','--stdio'],['serve','--local','--stdio'],['serve','--local','--tunnel'],['serve','-x'],['serve','--http','--local','--tunnel']])assert.equal((await pc.run(args)).code,2);
 const busy=http.createServer().listen(0,'127.0.0.1');await once(busy,'listening');t.after(()=>busy.close());await pc.run(['init']);await pc.run(['policy','set','admin.port',String(busy.address().port)]);
 const run=await pc.run(['serve','--http','--local']);assert.equal(run.code,2);assert.match(run.text,/port \d+ is in use/);
});
test('the home folder and Mizan\'s own state are never the workspace',t=>{
 const base=temp(t),state=path.join(base,'state');fs.mkdirSync(state);const home=process.env.HOME;process.env.HOME=base;t.after(()=>{process.env.HOME=home;});
 assert.equal(chooseFolder(state,base),path.join(base,'mizan'));assert.equal(chooseFolder(state,state),path.join(base,'mizan'));const project=path.join(base,'p');fs.mkdirSync(project);assert.equal(chooseFolder(state,project),project);
 assert.match(randomPassword(),/^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/);
});
test('a download with a wrong checksum is refused and leaves nothing behind',async t=>{
 const dir=temp(t),target=path.join(dir,'tool'),fetcher=async()=>new Response('content');await assert.rejects(download('https://example.test/x','0'.repeat(64),target,fetcher),/checksum/);assert.deepEqual(fs.readdirSync(dir),[]);
 await download('https://example.test/x',crypto.createHash('sha256').update('content').digest('hex'),target,fetcher);assert.equal(fs.readFileSync(target,'utf8'),'content');
});
test('a tunnel program that says nothing is stopped',{skip:process.platform==='win32'},async t=>{
 const dir=temp(t),fake=path.join(dir,'fake');fs.writeFileSync(fake,'#!/bin/sh\nexec sleep 60\n',{mode:0o755});await assert.rejects(openTunnel(fake,1,dir,{timeoutMs:200}),/no answer from Cloudflare/);
});
