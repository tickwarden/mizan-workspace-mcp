#!/usr/bin/env node
import fs from 'node:fs';
import {diffPolicy,loosening} from './policy-diff.js';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import {Writable} from 'node:stream';
import {promisify} from 'node:util';
import {spawnSync} from 'node:child_process';
import {checkPolicyFile,loadPolicy,validatePolicy,lintPolicy,isRetired} from './policy.js';
import {AuditLog,verifyAuditFile} from './audit.js';
import {ToolEngine,toolDefinitions} from './tools.js';
import {LocalAccounts} from './accounts.js';
import {resolveSafe,stateDirectory} from './paths.js';
import {startStdio} from './mcp.js';
import {serveHttp,writeStarterPolicy,COMMAND} from './serve.js';
import {isolationOf} from './sandbox.js';

const STATE=stateDirectory();
const scrypt=promisify(crypto.scrypt);
const policyPath=()=>path.resolve(process.env.MIZAN_CONFIG||path.join(STATE,'config.json'));
function usage(){console.log(`Mizan Workspace MCP

  mizan serve --http              Start on this computer. The first start creates the policy and an account.
        --tunnel                  Also open a public address, and print what to paste into Claude or ChatGPT
        --local                   Only this computer, whatever admin.host and MIZAN_PUBLIC_URL say
                                  --tunnel and --local also work without --http.
  mizan serve                     Run over stdio, for clients that start the program themselves

  mizan account list | invite     Show accounts; print a one-time invite
  mizan account add|passwd NAME   Create an account or change its password (asks for the password)
  mizan account reset NAME        Print a new random password
  mizan account remove NAME       End all access of an account
  mizan account url|rotate-url NAME   Print or replace the personal address, which signs in without a password

  mizan init [--root DIR]         Write a strict, read-only starter policy
  mizan config show|edit [POLICY] Print the effective policy, or edit it with "code --wait" (or MIZAN_EDITOR)
  mizan policy set KEY JSON       Change one setting, for example: mizan policy set shell.enabled false
  mizan policy diff NEWFILE       Compare with another policy; exit 3 if that one is weaker
  mizan policy explain PATH [POLICY]  Show whether a path can be read or written, and why
  mizan check [POLICY]            Validate the policy and print warnings
  mizan doctor [POLICY]           Show runtime, folders, audit log and shell isolation
  mizan tools                     List the MCP tools
  mizan audit verify FILE [--expect-head HASH] | checkpoint FILE
  mizan hash-password             Turn a password on stdin into scrypt$... form for MIZAN_ADMIN_PASSWORD

The policy is ~/.mizan/config.json. Variables: MIZAN_CONFIG, MIZAN_ROOTS, MIZAN_STATE_DIR, MIZAN_PUBLIC_URL, MIZAN_ADMIN_PASSWORD.`);}
function option(args,name){const i=args.indexOf(name);return i<0?null:args[i+1];}
const overHttp=(cmd,args)=>cmd==='admin'||cmd==='serve'&&['--http','--local','--tunnel'].some(x=>args.includes(x));
function preflightCli(cmd,args){
 if(args.some(x=>typeof x!=='string'||!x||x.includes('\0')||x.length>4096)||args.length>16)throw new Error('invalid_or_oversized_cli_arguments');
 const exact=(n,message)=>{if(args.length!==n)throw new Error(message);};
 if(['help','--help','-h'].includes(cmd)){exact(0,'help_takes_no_arguments');return;}
 if(cmd==='init'){if(args.length===0)return;if(args.length!==2||args[0]!=='--root'||args[1].startsWith('--'))throw new Error('usage: mizan init [--root DIR]');return;}
 if(cmd==='tools'||cmd==='hash-password'||cmd==='stdio'){exact(0,`${cmd}_takes_no_arguments`);return;}
 if(cmd==='serve'||cmd==='admin'){const known=cmd==='admin'?['--local','--tunnel']:['--http','--stdio','--local','--tunnel'],has=x=>args.includes(x);if(args.some(x=>!known.includes(x))||new Set(args).size!==args.length||overHttp(cmd,args)&&has('--stdio')||has('--local')&&has('--tunnel'))throw new Error('usage: mizan serve [--http] [--local|--tunnel]  or  mizan serve [--stdio]');return;}
 if(cmd==='check'||cmd==='doctor'){if(args.length>1||args[0]?.startsWith('-'))throw new Error(`usage: mizan ${cmd} [POLICY]`);return;}
 if(cmd==='config'){if(!['show','edit'].includes(args[0])||args.length>2||args[1]?.startsWith('-'))throw new Error('usage: mizan config show|edit [POLICY]');return;}
 if(cmd==='policy'){if(args[0]==='set'){if(args.length!==3||!/^[a-z]+(\.[A-Za-z]\w*){0,2}$/.test(args[1]))throw new Error('usage: mizan policy set KEY JSON, for example: mizan policy set shell.container.memoryMb 256');return;}if(args[0]==='diff'){if(args.length!==2||args[1].startsWith('-'))throw new Error('usage: mizan policy diff NEWFILE');return;}if(args[0]!=='explain'||args.length<2||args.length>3||args.slice(1).some(x=>x.startsWith('-')))throw new Error('usage: mizan policy explain PATH [POLICY]');return;}
 if(cmd==='account'){const[sub,user,...rest]=args,needsName=['add','passwd','reset','remove','url','rotate-url'].includes(sub);if(rest.length||!(needsName?user&&!user.startsWith('-'):['list','invite'].includes(sub)&&!user))throw new Error('usage: mizan account list|invite|add NAME|passwd NAME|reset NAME|remove NAME|url NAME|rotate-url NAME');return;}
 if(cmd==='audit'){const[sub,file,...tail]=args;if(!file||file.startsWith('-')||!['verify','checkpoint'].includes(sub))throw new Error('usage: mizan audit verify FILE [--expect-head HASH] | checkpoint FILE');if(sub==='checkpoint'&&tail.length)throw new Error('audit checkpoint takes no options');if(sub==='verify'&&(tail.length!==0&&tail.length!==2||tail.length===2&&(tail[0]!=='--expect-head'||! /^[a-f0-9]{64}$/.test(tail[1]))))throw new Error('invalid_audit_verify_options');return;}
 throw new Error(`unknown_command:${cmd}`);
}
function init(args){const target=policyPath();const root=path.resolve(option(args,'--root')||process.cwd());const rel=path.relative(root,target);if(rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)))throw new Error('policy file must be outside workspace roots');const raw={profile:'strict',roots:[root],fs:{allowWrite:false},shell:{enabled:false,allowCommands:[]},network:{enabled:false,allowDomains:[]},audit:{failClosed:true},session:{isolateWorkspaces:false}};validatePolicy(raw);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});const data=JSON.stringify(raw,null,2)+'\n';try{fs.writeFileSync(target,data,{flag:'wx',mode:0o600});}catch(e){if(e.code==='EEXIST')throw new Error(`policy already exists: ${target}`);throw e;}console.log(`Created ${target}\nWorkspace root: ${root}\nWriting, shell and internet are off.\nNext: ${COMMAND} serve --http`);}
// AI-assisted change (Claude): dry-run of the path guard; reads no file contents.
function explain(p,target){const check=write=>{if(write&&!p.fs.allowWrite)return{allowed:false,reason:'write_disabled'};try{resolveSafe(p,target,{write,allowMissing:true,allowRoot:!write});return{allowed:true};}catch(e){return{allowed:false,reason:e.message};}};return{path:target,read:check(false),write:check(true)};}
function readPolicyText(file){try{return fs.readFileSync(file,'utf8');}catch(e){if(e.code==='ENOENT')throw new Error(`there is no policy at ${file} yet. Create one with: ${COMMAND} serve --http  or  ${COMMAND} init`);throw e;}}
function setPolicy(key,text){const target=policyPath(),prior=readPolicyText(target),raw=JSON.parse(prior),parts=key.split('.');let value;try{value=JSON.parse(text);}catch{throw new Error('the value must be JSON: true, 8788, "text" or ["a","b"]');}if(isRetired(key))throw new Error(key==='admin.tunnel'?`admin.tunnel is gone. A public address opens only with: ${COMMAND} serve --http --tunnel`:`${key} belongs to a removed feature`);let at=raw;for(const part of parts.slice(0,-1)){if(!Object.hasOwn(at,part))at[part]={};at=at[part];if(!at||typeof at!=='object'||Array.isArray(at))throw new Error(`${part} is not a section`);}at[parts.at(-1)]=value;checkPolicyFile(raw,target); // AI-assisted fix (Claude)
 fs.writeFileSync(`${target}.bak-${Date.now()}`,prior,{mode:0o600,flag:'wx'});const temp=`${target}.tmp-${process.pid}`;fs.writeFileSync(temp,JSON.stringify(raw,null,2)+'\n',{mode:0o600,flag:'wx'});fs.renameSync(temp,target);console.log(`Saved ${key} to ${target}. Restart the server to apply.`);}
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
 const wanted=path.resolve(file||policyPath());readPolicyText(wanted);const target=fs.realpathSync(wanted),prior=fs.readFileSync(target,'utf8');
 const draft=`${target}.edit-${process.pid}.json`;
 fs.writeFileSync(draft,prior,{mode:0o600,flag:'wx'});
 let keep=false;
 try{
  openEditor(draft);
  const next=fs.readFileSync(draft,'utf8');
  if(next===prior){console.log('No changes.');return;}
  keep=true;
  try{checkPolicyFile(JSON.parse(next),target);}catch(e){throw new Error(`invalid policy, ${target} not changed: ${e.message}. Your edit is kept in ${draft}`);}
  if(fs.readFileSync(target,'utf8')!==prior)throw new Error(`${target} changed while you were editing. Your edit is kept in ${draft}`);
  fs.writeFileSync(`${target}.bak-${Date.now()}`,prior,{mode:0o600,flag:'wx'});
  fs.renameSync(draft,target);keep=false;
  console.log(`Saved ${target}. Restart the server to apply.`);
 }finally{if(!keep)fs.rmSync(draft,{force:true});}
}
async function account(sub,user){const accounts=new LocalAccounts(STATE);if(sub==='list'){console.log(JSON.stringify(accounts.list(),null,2));return;}if(sub==='invite'){console.log(`One-time invite, valid 24 hours: ${accounts.invite()}`);return;}if(sub==='remove'){accounts.remove(user);console.log('Removed.');return;}if(sub==='url'||sub==='rotate-url'){const key=sub==='url'?accounts.connector(user):accounts.rotateConnector(user);console.log(`${(process.env.MIZAN_PUBLIC_URL||`http://127.0.0.1:${load().admin.port}`).replace(/\/$/,'')}/lc/${key}`);return;}if(sub==='reset'){console.log(`New password for ${user}: ${await accounts.resetPassword(user)}\nOpen sessions of this account end, and its personal address is replaced (${COMMAND} account url ${user}).`);return;}const password=await readPassword(`Password for ${user} (12 or more characters): `);if(sub==='add')await accounts.create(user,password);else await accounts.setPassword(user,password);console.log('Saved.');}
// One rule for every command: the named file, MIZAN_CONFIG, MIZAN_ROOTS, then the policy that `init` and the first
// `serve --http` write. Only without any of these the current folder is used, read-only.
function load(file){if(file)return loadPolicy(path.resolve(file));if(process.env.MIZAN_CONFIG||process.env.MIZAN_ROOTS||!fs.existsSync(policyPath()))return loadPolicy();return loadPolicy(policyPath());}
/** Piped input is read as it is. In a terminal the program asks, and does not show what is typed. */
async function readPassword(label){
 if(!process.stdin.isTTY){const chunks=[];for await(const chunk of process.stdin)chunks.push(Buffer.from(chunk));return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/,'');}
 const muted=new Writable({write(chunk,encoding,done){done();}}),lines=readline.createInterface({input:process.stdin,output:muted,terminal:true});
 process.stderr.write(label);try{return await new Promise((resolve,reject)=>{lines.question('',resolve);lines.once('SIGINT',()=>reject(new Error('cancelled')));});}finally{lines.close();process.stderr.write('\n');}
}
// `-http` and `--http` mean the same.
const longOption=arg=>/^-[a-z][a-z-]+$/.test(arg)?`-${arg}`:arg;
async function main(argv){const [cmd=process.stdin.isTTY?'help':'serve',...rest]=argv,args=['serve','admin','init','audit'].includes(cmd)?rest.map(longOption):rest;preflightCli(cmd,args);if(cmd==='help'||cmd==='--help'||cmd==='-h'){usage();return 0;}if(cmd==='init'){init(args);return 0;}
 if(cmd==='account'){await account(args[0],args[1]);return 0;}
 if(cmd==='tools'){for(const t of toolDefinitions())console.log(`${t.name}\t${t.description}`);return 0;}
 if(cmd==='policy'&&args[0]==='set'){setPolicy(args[1],args[2]);return 0;}
 if(cmd==='policy'&&args[0]==='diff'){const current=policyPath();readPolicyText(current);const a=load(current),b=load(args[1]),loosens=loosening(a,b);console.log(JSON.stringify({changes:diffPolicy(JSON.parse(fs.readFileSync(current,'utf8')),JSON.parse(fs.readFileSync(path.resolve(args[1]),'utf8'))),loosens},null,2));return loosens.length?3:0;}
 if(cmd==='policy'){console.log(JSON.stringify(explain(load(args[2]),args[1]),null,2));return 0;}
 if(cmd==='check'){const p=load(args[0]);console.log(JSON.stringify({profile:p.profile,roots:p.roots,valid:true,findings:lintPolicy(p)},null,2));return 0;}
 if(cmd==='config'&&args[0]==='edit'){editPolicy(args[1]);return 0;}
 if(cmd==='config'&&args[0]==='show'){const p=load(args[1]);console.log(JSON.stringify(p,null,2));return 0;}
 if(cmd==='doctor'){const p=load(args[0]);const auditFile=p.audit.file||path.join(STATE,'audit.jsonl');let audit={ok:true,entries:0,note:'not started yet'};try{audit=verifyAuditFile(auditFile);}catch(e){if(e.code!=='ENOENT')audit={ok:false,reason:e.message};}const report={runtime:{node:process.version,minimum:'22'},policy:{profile:p.profile,roots:p.roots,findings:lintPolicy(p)},capabilities:{writes:p.fs.allowWrite,shell:p.shell.enabled,shellIsolation:p.shell.enabled?isolationOf(p):null,network:p.network.enabled,localAccounts:p.oauth.localAccounts,githubOAuth:Boolean(p.oauth.githubClientId&&process.env.MIZAN_GITHUB_CLIENT_SECRET)},audit:{file:auditFile,...audit},stateDir:STATE};console.log(JSON.stringify(report,null,2));return audit.ok?0:1;}
 if(cmd==='audit'){const [sub,file,...flags]=args;if(!file)throw new Error('usage: mizan audit verify FILE [--expect-head HASH] | checkpoint FILE');const v=verifyAuditFile(path.resolve(file),option(flags,'--expect-head'));console.log(JSON.stringify(sub==='checkpoint'?{entries:v.entries,head:v.head,verified:v.ok,warning:'Store this checkpoint outside the audited machine.'}:sub==='verify'?v:{error:'unknown audit command'},null,2));return v.ok&&['verify','checkpoint'].includes(sub)?0:2;}
 if(cmd==='hash-password'){const password=await readPassword('Password (12 or more characters): ');if(Buffer.byteLength(password)<12)throw new Error('password must be at least 12 bytes');const salt=crypto.randomBytes(16),digest=await scrypt(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});console.log(`scrypt$${salt.toString('base64url')}$${digest.toString('base64url')}`);return 0;}
 if(overHttp(cmd,args)){
  if(!process.env.MIZAN_CONFIG&&!process.env.MIZAN_ROOTS&&!fs.existsSync(policyPath())){writeStarterPolicy(policyPath(),STATE);console.error(`Created ${policyPath()}`);}
  return await serveHttp(load(),{stateDir:STATE,tunnel:args.includes('--tunnel')?true:args.includes('--local')?false:undefined});
 }
 if(cmd==='serve'||cmd==='stdio'){const p=load();if(process.stdin.isTTY)console.error(`Waiting for an MCP client on stdin (Ctrl+C stops). For an address to paste into Claude or ChatGPT, run: ${COMMAND} serve --http --tunnel${process.env.npm_command?'\nDid you type options? "npm exec" and "npm start" keep them for themselves unless a separate -- stands before them. npx passes them on.':''}`);const audit=new AuditLog(p.audit.file||path.join(STATE,'audit.jsonl'),p.audit);const engine=new ToolEngine(p,audit);startStdio(engine);for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{engine.dispose();process.exit(0);});return await new Promise(resolve=>process.stdin.once('end',()=>{engine.dispose();resolve(0);}));}
 throw new Error(`unknown command: ${cmd}`);
}
main(process.argv.slice(2)).then(code=>{if(code!==undefined)process.exitCode=code;}).catch(e=>{console.error(`mizan: ${e.message}`);process.exitCode=2;});
