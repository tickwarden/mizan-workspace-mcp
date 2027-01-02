import fs from 'node:fs';
import {validSchemePattern} from './url-schemes.js';
import path from 'node:path';
import os from 'node:os';
import {toolDefinitions} from './tools.js';
import {realTarget,stateDirectory,within} from './paths.js';

const ROOT_KEYS = new Set(['profile','roots','fs','shell','network','audit','oauth','admin','session','tools','transfer','guard']);
// Settings and tools of removed features. Policies that still name them keep working; `mizan check` reports them.
const RETIRED_KEYS = ['domains','oauth.operators','admin.tunnel'];
export const isRetired = key => RETIRED_KEYS.some(x=>key===x||key.startsWith(`${x}.`));
const RETIRED_TOOLS = new Set(['mizan_add_domain','mizan_list_domain','mizan_get_domain','mizan_edit_domain','mizan_remove_domain','mizan_operator','mizan_list_all_tools','mizan_manage_tool']);
function withoutRetired(raw) {
  const copy={...raw},found=[];
  for (const key of RETIRED_KEYS) { const [section,field]=key.split('.'); if (!field ? Object.hasOwn(copy,section) : copy[section] && typeof copy[section]==='object' && Object.hasOwn(copy[section],field)) { found.push(key); if (field) { copy[section]={...copy[section]}; delete copy[section][field]; } else delete copy[section]; } }
  if (copy.tools && typeof copy.tools==='object' && !Array.isArray(copy.tools)) {
    const tools=copy.tools={...copy.tools};
    if (Array.isArray(tools.disabled)) { for (const name of tools.disabled) if (RETIRED_TOOLS.has(name)) found.push(`tools.disabled: ${name}`); tools.disabled=tools.disabled.filter(name=>!RETIRED_TOOLS.has(name)); }
    for (const key of ['limits','perMinute']) if (tools[key] && typeof tools[key]==='object') tools[key]=Object.fromEntries(Object.entries(tools[key]).filter(([name])=>!RETIRED_TOOLS.has(name) || !found.push(`tools.${key}.${name}`)));
  }
  return {copy,found};
}
const ALLOWED = {
  fs: new Set(['maxReadBytes','maxWriteBytes','maxEntries','allowWrite','denyRead','denyWrite','sensitiveGlobs','persistUndo']),
  shell: new Set(['enabled','allowCommands','timeoutMs','maxOutputBytes','maxConcurrent','envAllow','backgroundTimeoutMs','denyCommands','denyArgs','container','sandbox','allowSchemes']),
  network: new Set(['enabled','allowDomains','denyDomains','schemes','ports','maxBytes','timeoutMs']),
  audit: new Set(['file','failClosed','maxBytes','rotate']),
  oauth: new Set(['githubClientId','githubScopes','allowedLogins','allowedEmails','requireVerifiedEmail','redirectUris','localAccounts','signup','connectorSignIn']),
  admin: new Set(['host','port','lockPolicy']),
  session: new Set(['isolateWorkspaces','ttlSeconds']),
  tools: new Set(['disabled','limits','perMinute','maxResultChars']),
  transfer: new Set(['sources']),
  guard: new Set(['mode'])
};
export const DEFAULTS = Object.freeze({
  profile:'strict', maxReadBytes:1_048_576, maxWriteBytes:524_288, maxEntries:5_000,
  allowWrite:false, auditFailClosed:true, shellEnabled:false, shellTimeoutMs:15_000,
  shellOutputBytes:64_000, sessionIsolation:true, githubScopes:['read:user'], githubRequireVerifiedEmail:false
});
const object = (x, n) => { if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error(`${n} must be an object`); };
const stringArray = (x, n) => { if (!Array.isArray(x) || x.some(v => typeof v !== 'string' || !v.trim())) throw new Error(`${n} must be a string array`); };
const int = (x, n, min=1) => { if (!Number.isSafeInteger(x) || x < min) throw new Error(`${n} must be an integer >= ${min}`); };

export function validatePolicy(raw, {cwd=process.cwd()}={}) {
  object(raw,'policy');
  const {copy,found:retired}=withoutRetired(raw); raw=copy;
  for (const k of Object.keys(raw)) if (!ROOT_KEYS.has(k)) throw new Error(`unknown policy key: ${k}`);
  if (raw.profile !== undefined && !['strict','balanced','open'].includes(raw.profile)) throw new Error('profile must be strict, balanced, or open');
  const roots=raw.roots ?? [cwd]; stringArray(roots,'roots');
  if(!roots.length)throw new Error('at least one workspace root is required');
  const canonical=roots.map(x=>fs.realpathSync(path.resolve(x)));
  if(canonical.some(root=>!fs.statSync(root).isDirectory()))throw new Error('workspace roots must be directories');
  const home=realTarget(os.homedir());
  if (canonical.some(r=>within(r,home))) throw new Error('root cannot be a filesystem root or home directory, or contain the home directory: run mizan inside a project folder, or choose one with "mizan init --root DIR"');
  if (new Set(canonical).size!==canonical.length) throw new Error('roots must be unique');
  for (const [section,keys] of Object.entries(ALLOWED)) if (raw[section]!==undefined) {
    object(raw[section],section); for (const k of Object.keys(raw[section])) if (!keys.has(k)) throw new Error(`unknown ${section} key: ${k}`);
  }
  const p={
    profile:raw.profile ?? DEFAULTS.profile, roots:canonical,
    fs:{maxReadBytes:DEFAULTS.maxReadBytes,maxWriteBytes:DEFAULTS.maxWriteBytes,maxEntries:DEFAULTS.maxEntries,allowWrite:DEFAULTS.allowWrite,denyRead:[],denyWrite:[],sensitiveGlobs:[],persistUndo:true,...(raw.fs??{})},
    shell:{enabled:DEFAULTS.shellEnabled,allowCommands:[],denyCommands:[],denyArgs:[],timeoutMs:DEFAULTS.shellTimeoutMs,maxOutputBytes:DEFAULTS.shellOutputBytes,maxConcurrent:2,backgroundTimeoutMs:600_000,sandbox:'auto',allowSchemes:raw.profile==='open'?['*://']:['https://'],envAllow:['PATH','HOME','LANG','LC_ALL','TERM'],...(raw.shell??{}),container:{enabled:false,https:false,image:'node:22-alpine',memoryMb:512,cpus:1,pidsLimit:128,...(raw.shell?.container??{})}},
    network:{enabled:false,allowDomains:[],denyDomains:['localhost','*.localhost','*.local','*.internal'],schemes:['https'],ports:[443],maxBytes:1_048_576,timeoutMs:10_000,...(raw.network??{})},
    audit:{file:null,failClosed:DEFAULTS.auditFailClosed,maxBytes:64*1024*1024,rotate:true,...(raw.audit??{})},
    oauth:{githubScopes:[...DEFAULTS.githubScopes],allowedLogins:[],allowedEmails:[],requireVerifiedEmail:false,redirectUris:[],localAccounts:false,signup:'invite',connectorSignIn:true,...(raw.oauth??{})},
    admin:{host:'127.0.0.1',port:8787,lockPolicy:false,...(raw.admin??{})},
    session:{isolateWorkspaces:DEFAULTS.sessionIsolation,ttlSeconds:43200,...(raw.session??{})},
    tools:{disabled:[],limits:{},perMinute:{},maxResultChars:20_000,...(raw.tools??{})},
    transfer:{sources:[],...(raw.transfer??{})},
    guard:{mode:'off',...(raw.guard??{})}
  };
  for (const [k,v] of Object.entries({maxReadBytes:p.fs.maxReadBytes,maxWriteBytes:p.fs.maxWriteBytes,maxEntries:p.fs.maxEntries,'shell.timeoutMs':p.shell.timeoutMs,'shell.maxOutputBytes':p.shell.maxOutputBytes,'shell.maxConcurrent':p.shell.maxConcurrent,'admin.port':p.admin.port,'session.ttlSeconds':p.session.ttlSeconds,'audit.maxBytes':p.audit.maxBytes,'network.maxBytes':p.network.maxBytes,'network.timeoutMs':p.network.timeoutMs})) int(v,k);
  if(p.session.ttlSeconds>7*24*60*60||p.fs.maxReadBytes>64*1024*1024||p.fs.maxWriteBytes>16*1024*1024||p.fs.maxEntries>100_000||p.shell.timeoutMs>120_000||p.shell.maxConcurrent>8||p.shell.maxOutputBytes>16*1024*1024||p.network.maxBytes>16*1024*1024||p.network.timeoutMs>60_000)throw new Error('configured resource budget exceeds hard ceiling');
  if(!['off','suspect','external'].includes(p.guard.mode))throw new Error('guard.mode must be off, suspect, or external');
  if(!['auto','require','off'].includes(p.shell.sandbox))throw new Error('shell.sandbox must be auto, require, or off');
  stringArray(p.transfer.sources,'transfer.sources');
  p.transfer.sources=p.transfer.sources.map(source=>{
    if(!path.isAbsolute(source))throw new Error('transfer.sources needs absolute paths');
    const st=fs.lstatSync(source,{throwIfNoEntry:false});if(!st?.isDirectory())throw new Error(`transfer.sources: ${source} is not an existing folder`);
    const real=fs.realpathSync(source);if(within(real,home))throw new Error('transfer.sources cannot name a filesystem root, the home directory or a folder that contains it');
    if(canonical.some(root=>within(root,real)||within(real,root)))throw new Error('transfer.sources must not overlap a workspace root');
    return real;
  });
  if(new Set(p.transfer.sources).size!==p.transfer.sources.length)throw new Error('transfer.sources must be unique');
  for (const k of ['denyRead','denyWrite','sensitiveGlobs']) stringArray(p.fs[k],`fs.${k}`);
  {const c=p.shell.container;if(raw.shell?.container!==undefined)object(raw.shell.container,'shell.container');
   for(const k of Object.keys(c))if(!['enabled','https','image','memoryMb','cpus','pidsLimit'].includes(k))throw new Error(`unknown shell.container key: ${k}`);
   if(typeof c.enabled!=='boolean'||typeof c.image!=='string'||!/^[a-z0-9][a-z0-9._\/:@-]{0,200}$/i.test(c.image))throw new Error('shell.container.enabled or image is invalid');
   for(const k of ['memoryMb','cpus','pidsLimit'])int(c[k],`shell.container.${k}`);
   if(c.memoryMb<16||c.memoryMb>16384||c.cpus>32||c.pidsLimit>4096)throw new Error('shell.container limits out of range');}
  if(typeof p.shell.container.https!=='boolean')throw new Error('shell.container.https must be a boolean');
  if(p.shell.container.https&&(!p.shell.container.enabled||!p.network.enabled||!p.network.allowDomains?.length))throw new Error('shell.container.https requires shell.container.enabled, network.enabled and network.allowDomains');
  for (const k of ['allowCommands','envAllow','allowSchemes']) stringArray(p.shell[k],`shell.${k}`);
  for(const value of p.shell.allowSchemes)if(!validSchemePattern(value))throw new Error(`shell.allowSchemes: ${value} is not a scheme such as https:// or *://`);
  for (const k of ['allowDomains','denyDomains']) stringArray(p.network[k],`network.${k}`);
  for (const k of ['allowedLogins','allowedEmails','githubScopes','redirectUris']) stringArray(p.oauth[k],`oauth.${k}`);
  stringArray(p.tools.disabled,'tools.disabled');
  const knownTools=new Set(toolDefinitions().map(x=>x.name));for(const name of p.tools.disabled)if(!knownTools.has(name))throw new Error(`unknown tool in tools.disabled: ${name}`);
  int(p.tools.maxResultChars,'tools.maxResultChars');if(p.tools.maxResultChars<2000||p.tools.maxResultChars>400_000)throw new Error('tools.maxResultChars must be between 2000 and 400000');
  object(p.tools.limits,'tools.limits');for(const [name,limit] of Object.entries(p.tools.limits)){if(!knownTools.has(name)||name==='mizan_status')throw new Error(`tool cannot be limited: ${name}`);int(limit,`tools.limits.${name}`);}
  object(p.tools.perMinute,'tools.perMinute');for(const [name,limit] of Object.entries(p.tools.perMinute)){if(!knownTools.has(name)||name==='mizan_status')throw new Error(`tool cannot be limited: ${name}`);int(limit,`tools.perMinute.${name}`);if(limit>10_000)throw new Error('tools.perMinute exceeds hard ceiling');}
  int(p.shell.backgroundTimeoutMs,'shell.backgroundTimeoutMs');if(p.shell.backgroundTimeoutMs>3_600_000)throw new Error('shell.backgroundTimeoutMs exceeds one hour');
  if(typeof p.oauth.localAccounts!=='boolean'||typeof p.oauth.connectorSignIn!=='boolean'||typeof p.fs.persistUndo!=='boolean')throw new Error('oauth.localAccounts, oauth.connectorSignIn and fs.persistUndo must be booleans');
  if(!['invite','first','open','off'].includes(p.oauth.signup))throw new Error('oauth.signup must be invite, first, open, or off');
  for(const k of ['denyCommands','denyArgs'])stringArray(p.shell[k],`shell.${k}`);
  if(typeof p.audit.rotate!=='boolean'||typeof p.admin.lockPolicy!=='boolean')throw new Error('audit.rotate and admin.lockPolicy must be booleans');
  if(typeof p.audit.failClosed!=='boolean'||typeof p.oauth.requireVerifiedEmail!=='boolean'||typeof p.session.isolateWorkspaces!=='boolean')throw new Error('audit.failClosed, oauth.requireVerifiedEmail and session.isolateWorkspaces must be booleans');
  if(typeof p.admin.host!=='string'||!p.admin.host.trim()||p.admin.port>65535)throw new Error('admin host/port invalid');
  if(!Array.isArray(p.network.schemes)||p.network.schemes.some(x=>x!=='https'))throw new Error('network.schemes supports HTTPS only');
  if(!Array.isArray(p.network.ports)||p.network.ports.some(x=>!Number.isInteger(x)||x<1||x>65535))throw new Error('network.ports must be valid TCP ports');
  if(p.oauth.githubScopes.some(x=>!['read:user','user:email','read:org','repo','gist'].includes(x)))throw new Error('unsupported GitHub OAuth scope');
  for (const key of ['allowWrite']) if (typeof p.fs[key]!=='boolean') throw new Error(`fs.${key} must be boolean`);
  if (typeof p.shell.enabled!=='boolean'||typeof p.network.enabled!=='boolean') throw new Error('shell.enabled and network.enabled must be booleans');
  if(p.audit.file){const auditPath=path.resolve(p.audit.file);if(canonical.some(root=>within(root,auditPath)))throw new Error('audit file must be outside workspace roots');p.audit.file=auditPath;}
  const shellOn=p.profile==='strict'?raw.shell?.enabled??false:p.shell.enabled;
  if(p.oauth.signup==='open'&&shellOn)throw new Error('oauth.signup open cannot be combined with shell.enabled: anyone could run commands');
  if (p.profile==='strict') { p.fs.allowWrite=raw.fs?.allowWrite ?? false; p.shell.enabled=raw.shell?.enabled ?? false; p.network.enabled=raw.network?.enabled ?? false; }
  p.roots=canonical;
  // Not enumerable: this is a remark about the file, not a setting.
  Object.defineProperty(p,'retired',{value:retired});
  return p;
}
/** Inside a workspace, the file tools could read the password hashes and access tokens of every account. */
function outsideState(p) {
  const state=realTarget(stateDirectory());
  for (const root of p.roots) if (within(root,state)) throw new Error(`the workspace root ${root} contains Mizan's own state folder ${state}: choose a folder below it, or set MIZAN_STATE_DIR to another place`);
  for (const source of p.transfer.sources) if (within(source,state)) throw new Error(`transfer.sources: ${source} contains Mizan's own state folder ${state}`);
  return p;
}
// AI-written (Claude): every check that start-up makes on a policy file, so that nothing saves a policy that will not start.
export function checkPolicyFile(raw,file){
  const p=validatePolicy(raw),absolute=path.resolve(file);
  if(p.roots.some(root=>within(root,absolute)))throw new Error('policy file must be outside workspace roots');
  return outsideState(p);
}
export function loadPolicy(file=process.env.MIZAN_CONFIG) {
  if (!file) return outsideState(validatePolicy({roots:(process.env.MIZAN_ROOTS||process.cwd()).split(path.delimiter)}));
  const absolute=path.resolve(file);let fd;
  try{fd=fs.openSync(absolute,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size>1_048_576)throw new Error('policy file must be a bounded regular single-link file');const chunks=[],block=Buffer.alloc(65_536);let total=0,n;while((n=fs.readSync(fd,block,0,block.length,null))>0){total+=n;if(total>1_048_576)throw new Error('policy_file_too_large');chunks.push(Buffer.from(block.subarray(0,n)));}const bytes=Buffer.concat(chunks),raw=bytes.toString('utf8');if(!Buffer.from(raw,'utf8').equals(bytes))throw new Error('policy_file_must_be_utf8');const p=checkPolicyFile(JSON.parse(raw),absolute);p.configFile=absolute;return p;}finally{if(fd!==undefined)fs.closeSync(fd);}
}
export function lintPolicy(p) {
  const a=[];
  for (const key of p.retired ?? []) a.push({level:'info',code:'retired-setting',message:key==='admin.tunnel'?'admin.tunnel is ignored. A public address opens only with: mizan serve --http --tunnel':`${key} belongs to a removed feature and is ignored.`});
  if (p.profile==='open') a.push({level:'warning',code:'open-profile',message:'Open mode is not a sandbox; use only for a trusted single-user environment.'});
  if (p.shell.enabled&&!p.shell.allowCommands.length) a.push({level:'warning',code:'shell-allows-nothing',message:'Shell is enabled but shell.allowCommands is empty, so every command is refused. ["*"] allows all.'});
  if (p.network.enabled&&!p.network.allowDomains.length) a.push({level:'warning',code:'network-allows-nothing',message:'Network is enabled but network.allowDomains is empty, so every address is refused. ["*"] allows all.'});
  if (!['127.0.0.1','::1','localhost'].includes(p.admin.host)) a.push({level:'warning',code:'admin-public-bind',message:'Admin UI is not loopback-bound; require TLS and upstream authentication.'});
  return a;
}
