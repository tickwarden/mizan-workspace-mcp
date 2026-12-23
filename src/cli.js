#!/usr/bin/env node
import fs from 'node:fs';
import {diffPolicy,loosening} from './policy-diff.js';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {promisify} from 'node:util';
import {spawnSync} from 'node:child_process';
import {loadPolicy,validatePolicy,lintPolicy} from './policy.js';
import {AuditLog,verifyAudit} from './audit.js';
import {ToolEngine,toolDefinitions} from './tools.js';
import {LocalAccounts} from './accounts.js';
import {resolveSafe} from './paths.js';
import {startStdio} from './mcp.js';
import {startHttpServer} from './http.js';

const STATE=process.env.MIZAN_STATE_DIR||path.join(os.homedir(),'.mizan');
const scrypt=promisify(crypto.scrypt);
function usage(){console.log(`Mizan Workspace MCP — policy-first MCP server\n\nUsage:\n  mizan serve [--stdio|--http]     Run MCP over stdio (default) or HTTP OAuth transport\n  mizan admin                     Start loopback admin console and HTTP MCP transport\n  mizan init [--root DIR]         Write a strict, read-only starter policy\n  mizan check [POLICY]            Validate policy and print warnings\n  mizan doctor [POLICY]           Inspect runtime, roots, audit and shell/network posture\n  mizan config show [POLICY]      Print validated effective policy\n  mizan config edit [POLICY]      Edit the policy in "code --wait" (or MIZAN_EDITOR), validate, then save\n  mizan policy explain PATH [POLICY]  Show whether a path is readable/writable and why\n  mizan policy diff NEWFILE       Show changes; exit 3 if the new file is weaker
  mizan policy set SECTION.KEY JSON  Validate and save one setting (keeps a backup)\n  mizan account list|invite|add NAME|passwd NAME|remove NAME|url NAME|rotate-url NAME   (password on stdin)\n  mizan tools                     Print available MCP tool names and descriptions\n  mizan audit verify FILE [--expect-head HASH]\n  mizan audit checkpoint FILE\n  mizan github status             Show GitHub CLI installation/auth status\n  mizan hash-password             Read a password on stdin and output scrypt$... form\n  mizan help\n\nSet MIZAN_CONFIG, MIZAN_ROOTS, MIZAN_STATE_DIR, MIZAN_ADMIN_PASSWORD.\n`);}
function option(args,name){const i=args.indexOf(name);return i<0?null:args[i+1];}
function preflightCli(cmd,args){
 if(args.some(x=>typeof x!=='string'||!x||x.includes('\0')||x.length>4096)||args.length>16)throw new Error('invalid_or_oversized_cli_arguments');
 const exact=(n,message)=>{if(args.length!==n)throw new Error(message);};
 if(['help','--help','-h'].includes(cmd)){exact(0,'help_takes_no_arguments');return;}
 if(cmd==='init'){if(args.length===0)return;if(args.length!==2||args[0]!=='--root'||args[1].startsWith('--'))throw new Error('usage: mizan init [--root DIR]');return;}
 if(cmd==='tools'||cmd==='admin'||cmd==='hash-password'||cmd==='stdio'){exact(0,`${cmd}_takes_no_arguments`);return;}
 if(cmd==='serve'){if(args.some(x=>!['--http','--stdio'].includes(x))||new Set(args).size!==args.length||args.includes('--http')&&args.includes('--stdio'))throw new Error('usage: mizan serve [--stdio|--http]');return;}
 if(cmd==='check'||cmd==='doctor'){if(args.length>1||args[0]?.startsWith('-'))throw new Error(`usage: mizan ${cmd} [POLICY]`);return;}
 if(cmd==='config'){if(!['show','edit'].includes(args[0])||args.length>2||args[1]?.startsWith('-'))throw new Error('usage: mizan config show|edit [POLICY]');return;}
 if(cmd==='policy'){if(args[0]==='set'){if(args.length!==3||!/^[a-z]+(\.[A-Za-z]+)?$/.test(args[1]))throw new Error('usage: mizan policy set SECTION.KEY JSON');return;}if(args[0]==='diff'){if(args.length!==2||args[1].startsWith('-'))throw new Error('usage: mizan policy diff NEWFILE');return;}if(args[0]!=='explain'||args.length<2||args.length>3||args.slice(1).some(x=>x.startsWith('-')))throw new Error('usage: mizan policy explain PATH [POLICY]');return;}
 if(cmd==='account'){const[sub,user,...rest]=args,needsName=['add','passwd','remove','url','rotate-url'].includes(sub);if(rest.length||!(needsName?user&&!user.startsWith('-'):['list','invite'].includes(sub)&&!user))throw new Error('usage: mizan account list|invite|add NAME|passwd NAME|remove NAME|url NAME|rotate-url NAME');return;}
 if(cmd==='github'){if(args[0]!=='status'||args.length!==1)throw new Error('usage: mizan github status');return;}
 if(cmd==='audit'){const[sub,file,...tail]=args;if(!file||file.startsWith('-')||!['verify','checkpoint'].includes(sub))throw new Error('usage: mizan audit verify FILE [--expect-head HASH] | checkpoint FILE');if(sub==='checkpoint'&&tail.length)throw new Error('audit checkpoint takes no options');if(sub==='verify'&&(tail.length!==0&&tail.length!==2||tail.length===2&&(tail[0]!=='--expect-head'||! /^[a-f0-9]{64}$/.test(tail[1]))))throw new Error('invalid_audit_verify_options');return;}
 throw new Error(`unknown_command:${cmd}`);
}
function init(args){const target=path.resolve(process.env.MIZAN_CONFIG||path.join(STATE,'config.json'));const root=path.resolve(option(args,'--root')||process.cwd());const rel=path.relative(root,target);if(rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)))throw new Error('policy file must be outside workspace roots');const raw={profile:'strict',roots:[root],fs:{allowWrite:false},shell:{enabled:false,allowCommands:[]},network:{enabled:false,allowDomains:[]},audit:{failClosed:true},session:{isolateWorkspaces:true}};validatePolicy(raw);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});const data=JSON.stringify(raw,null,2)+'\n';try{fs.writeFileSync(target,data,{flag:'wx',mode:0o600});}catch(e){if(e.code==='EEXIST')throw new Error(`policy already exists: ${target}`);throw e;}console.log(`Created ${target}\nWorkspace root: ${root}\nRead/write and shell: disabled by default.`);}
// AI-assisted change (Claude): dry-run of the path guard; reads no file contents.
function explain(p,target){const check=write=>{if(write&&!p.fs.allowWrite)return{allowed:false,reason:'write_disabled'};try{resolveSafe(p,target,{write,allowMissing:true,allowRoot:!write});return{allowed:true};}catch(e){return{allowed:false,reason:e.message};}};return{path:target,read:check(false),write:check(true)};}
function setPolicy(key,text){const target=path.resolve(process.env.MIZAN_CONFIG||path.join(STATE,'config.json')),prior=fs.readFileSync(target,'utf8'),raw=JSON.parse(prior),[section,field]=key.split('.');const value=JSON.parse(text);if(field){raw[section]={...(raw[section]??{}),[field]:value};}else raw[section]=value;validatePolicy(raw);fs.writeFileSync(`${target}.bak-${Date.now()}`,prior,{mode:0o600,flag:'wx'});const temp=`${target}.tmp-${process.pid}`;fs.writeFileSync(temp,JSON.stringify(raw,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(temp,target);console.log(`Saved ${key} to ${target}. Restart the server to apply.`);}
// AI-assisted change (Claude): `mizan config edit`. The editor only touches a private draft;
// the live policy is replaced after the draft passes validation.
function openEditor(file){
 const command=(process.env.MIZAN_EDITOR||'code --wait').trim();
 let result;
 if(process.platform==='win32'){
  // `code` is a .cmd shim on Windows and needs a shell, so refuse paths cmd.exe would expand.
  if(/["%]/.test(file))throw new Error('unsupported_characters_in_policy_path');
  result=spawnSync(`${command} "${file}"`,{stdio:'inherit',shell:true});
 }else{const[bin,...flags]=command.split(/\s+/);result=spawnSync(bin,[...flags,file],{stdio:'inherit'});}
 if(result.error?.code==='ENOENT')throw new Error(`editor not found: ${command} (install the "code" shell command or set MIZAN_EDITOR)`);
 if(result.error)throw result.error;
 if(result.status!==0)throw new Error(`editor exited with ${result.status??result.signal}: ${command}`);
}
function editPolicy(file){
 const target=fs.realpathSync(path.resolve(file||process.env.MIZAN_CONFIG||path.join(STATE,'config.json'))),prior=fs.readFileSync(target,'utf8');
 const draft=`${target}.edit-${process.pid}.json`;
 fs.writeFileSync(draft,prior,{mode:0o600,flag:'wx'});
 let keep=false;
 try{
  openEditor(draft);
  const next=fs.readFileSync(draft,'utf8');
  if(next===prior){console.log('No changes.');return;}
  keep=true;
  try{validatePolicy(JSON.parse(next));}catch(e){throw new Error(`invalid policy, ${target} not changed: ${e.message}. Your edit is kept in ${draft}`);}
  if(fs.readFileSync(target,'utf8')!==prior)throw new Error(`${target} changed while you were editing. Your edit is kept in ${draft}`);
  fs.writeFileSync(`${target}.bak-${Date.now()}`,prior,{mode:0o600,flag:'wx'});
  fs.renameSync(draft,target);keep=false;
  console.log(`Saved ${target}. Restart the server to apply.`);
 }finally{if(!keep)fs.rmSync(draft,{force:true});}
}
async function account(sub,user){const accounts=new LocalAccounts(STATE);if(sub==='list'){console.log(JSON.stringify(accounts.list(),null,2));return;}if(sub==='invite'){console.log(`One-time invite, valid 24 hours: ${accounts.invite()}`);return;}if(sub==='remove'){accounts.remove(user);console.log('Removed.');return;}if(sub==='url'||sub==='rotate-url'){const key=sub==='url'?accounts.connector(user):accounts.rotateConnector(user);console.log(`${(process.env.MIZAN_PUBLIC_URL||'http://127.0.0.1:8787').replace(/\/$/,'')}/lc/${key}`);return;}const chunks=[];for await(const chunk of process.stdin)chunks.push(Buffer.from(chunk));const password=Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/,'');if(sub==='add')await accounts.create(user,password);else await accounts.setPassword(user,password);console.log('Saved.');}
function load(file){return file?loadPolicy(path.resolve(file)):loadPolicy();}
async function main(argv){const [cmd='serve',...args]=argv;preflightCli(cmd,args);if(cmd==='help'||cmd==='--help'||cmd==='-h'){usage();return 0;}if(cmd==='init'){init(args);return 0;}
 if(cmd==='account'){await account(args[0],args[1]);return 0;}
 if(cmd==='tools'){for(const t of toolDefinitions())console.log(`${t.name}\t${t.description}`);return 0;}
 if(cmd==='policy'&&args[0]==='set'){setPolicy(args[1],args[2]);return 0;}
 if(cmd==='policy'&&args[0]==='diff'){const current=path.resolve(process.env.MIZAN_CONFIG||path.join(STATE,'config.json')),a=load(current),b=load(args[1]),loosens=loosening(a,b);console.log(JSON.stringify({changes:diffPolicy(JSON.parse(fs.readFileSync(current,'utf8')),JSON.parse(fs.readFileSync(path.resolve(args[1]),'utf8'))),loosens},null,2));return loosens.length?3:0;}
 if(cmd==='policy'){console.log(JSON.stringify(explain(load(args[2]),args[1]),null,2));return 0;}
 if(cmd==='check'){const p=load(args[0]);console.log(JSON.stringify({profile:p.profile,roots:p.roots,valid:true,findings:lintPolicy(p)},null,2));return 0;}
 if(cmd==='config'&&args[0]==='edit'){editPolicy(args[1]);return 0;}
 if(cmd==='config'&&args[0]==='show'){const p=load(args[1]);console.log(JSON.stringify(p,null,2));return 0;}
 if(cmd==='doctor'){const p=load(args[0]);const auditFile=p.audit.file||path.join(STATE,'audit.jsonl');let audit={ok:false,reason:'audit file missing'};try{audit=verifyAudit(fs.readFileSync(auditFile,'utf8'));}catch{}const report={runtime:{node:process.version,minimum:'22'},policy:{profile:p.profile,roots:p.roots,findings:lintPolicy(p)},capabilities:{writes:p.fs.allowWrite,shell:p.shell.enabled,network:p.network.enabled,githubOAuth:Boolean(p.oauth.githubClientId&&process.env.MIZAN_GITHUB_CLIENT_SECRET)},audit:{file:auditFile,...audit},stateDir:STATE};console.log(JSON.stringify(report,null,2));return audit.ok?0:1;}
 if(cmd==='audit'){const [sub,file,...flags]=args;if(!file)throw new Error('usage: mizan audit verify FILE [--expect-head HASH] | checkpoint FILE');const text=fs.readFileSync(path.resolve(file),'utf8'),v=verifyAudit(text,option(flags,'--expect-head'));console.log(JSON.stringify(sub==='checkpoint'?{entries:v.entries,head:v.head,verified:v.ok,warning:'Store this checkpoint outside the audited machine.'}:sub==='verify'?v:{error:'unknown audit command'},null,2));return v.ok&&['verify','checkpoint'].includes(sub)?0:2;}
 if(cmd==='hash-password'){const chunks=[];for await(const chunk of process.stdin)chunks.push(Buffer.from(chunk));const password=Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/,'');if(Buffer.byteLength(password)<12)throw new Error('password must be at least 12 bytes');const salt=crypto.randomBytes(16),digest=await scrypt(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});console.log(`scrypt$${salt.toString('base64url')}$${digest.toString('base64url')}`);return 0;}
 if(cmd==='github'&&args[0]==='status'){const result=spawnSync('gh',['auth','status'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']});if(result.error?.code==='ENOENT'){console.log('GitHub CLI (gh) is not installed. OAuth login does not require gh.');return 1;}console.log((result.stdout||'')+(result.stderr||''));return result.status??1;}
 if(cmd==='admin'||(cmd==='serve'&&args.includes('--http'))){const p=load();const {server,summary,close}=await startHttpServer(p,{admin:true,oauth:true});await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});const addr=server.address();console.error(`Mizan HTTP MCP and admin listening at http://${typeof addr==='object'?addr.address:''}:${typeof addr==='object'?addr.port:''}/mcp`);console.error('Admin console: /admin (operator password required). For remote OAuth, set MIZAN_PUBLIC_URL and terminate TLS at a trusted proxy.');const {stateDir,accounts,grants}=summary();console.error(`State: ${stateDir} (${accounts} local account(s), ${grants} active grant(s))`);return await new Promise(resolve=>{const stop=()=>close().then(()=>resolve(0));process.once('SIGINT',stop);process.once('SIGTERM',stop);});}
 if(cmd==='serve'||cmd==='stdio'){const p=load();const audit=new AuditLog(p.audit.file||path.join(STATE,'audit.jsonl'),p.audit);const engine=new ToolEngine(p,audit);startStdio(engine);for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{engine.dispose();process.exit(0);});return await new Promise(resolve=>process.stdin.once('end',()=>{engine.dispose();resolve(0);}));}
 throw new Error(`unknown command: ${cmd}`);
}
main(process.argv.slice(2)).then(code=>{if(code!==undefined)process.exitCode=code;}).catch(e=>{console.error(`mizan: ${e.message}`);process.exitCode=2;});
