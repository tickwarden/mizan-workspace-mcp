import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {compileGlob} from './glob.js';

const SECRET=/(^|\/)(\.git|\.env(?:\.[^/]+)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(?:rsa|ed25519|ecdsa|dsa)[^/]*|\.ssh|\.aws|\.gnupg|\.kube|\.docker)(\/|$)|\.(?:pem|key|p12|pfx|kdbx)$/i;
export const isSensitivePath=value=>SECRET.test(value);
const LOCKED=/(^|\/)(\.git|\.mizan)(\/|$)|(^|\/)\.mcp\.json$/i;
/** Where Mizan keeps accounts, workspaces and logs. */
export const stateDirectory=()=>path.resolve(process.env.MIZAN_STATE_DIR||path.join(os.homedir(),'.mizan'));
/** The real path, also when the last folders do not exist yet. */
export function realTarget(file){const absolute=path.resolve(file);try{return fs.realpathSync(absolute);}catch(e){const parent=path.dirname(absolute);if(e.code!=='ENOENT'||parent===absolute)throw e;return path.join(realTarget(parent),path.basename(absolute));}}
/** Whether `b` is `a` or lies below it. */
export const within=(a,b)=>{const r=path.relative(a,b);return r===''||(r!=='..'&&!r.startsWith(`..${path.sep}`)&&!path.isAbsolute(r));};
export const relativeFor=(root,file)=>path.relative(root,file).split(path.sep).join('/')||'.';
// AI-assisted change (Claude): deny rules cover whole subtrees. See CREDITS.md.
const TRASH=/(^|\/)\.mizan-trash(\/|$)/i;
const compiled=new Map();
function denyRule(pattern){
  let rule=compiled.get(pattern);
  if(!rule){if(compiled.size>=1000)compiled.clear();compiled.set(pattern,rule=compileGlob(pattern.replace(/^(?:\.?\/)+/,'').replace(/(?:\/\*\*)+\/?$|\/+$/,'')));}
  return rule;
}
export function isDeniedPath(policy,relative,write=false){
  const patterns=write?policy.fs.denyWrite:[...policy.fs.denyRead,...policy.fs.sensitiveGlobs];
  if(!patterns.length)return false;
  const parts=relative.split('/'),prefixes=parts.map((_,i)=>parts.slice(0,i+1).join('/'));
  return patterns.some(pattern=>{const rule=denyRule(pattern);return prefixes.some(prefix=>rule(prefix));});
}
// Moving or trashing must not relocate a denied file or folder, or one with denied descendants, out from under its rule.
export function assertMovable(policy,{root,absolute,relative=relativeFor(root,absolute)}){
  if(!policy.fs.denyRead.length&&!policy.fs.denyWrite.length&&!policy.fs.sensitiveGlobs.length)return;
  if(isDeniedPath(policy,relative,false))throw new Error('denied_read_path');
  if(!fs.lstatSync(absolute).isDirectory())return;
  const stack=[absolute];let seen=0;
  while(stack.length){
    const dir=stack.pop();
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      if(++seen>policy.fs.maxEntries)throw new Error('subtree_too_large_to_verify');
      const child=path.join(dir,entry.name),inside=relativeFor(root,child);
      if(isDeniedPath(policy,inside,false)||isDeniedPath(policy,inside,true))throw new Error('denied_descendant');
      if(entry.isDirectory())stack.push(child);
    }
  }
}

// AI-written (Claude): moving or copying a folder must not create files below it where writing is denied.
export function assertDestination(policy,source,target){
  if(!policy.fs.denyWrite.length||!fs.lstatSync(source.absolute).isDirectory())return;
  const stack=[''];let seen=0;
  while(stack.length){
    const folder=stack.pop();
    for(const entry of fs.readdirSync(path.join(source.absolute,folder),{withFileTypes:true})){
      if(++seen>policy.fs.maxEntries)throw new Error('subtree_too_large_to_verify');
      const inside=path.join(folder,entry.name);
      if(isDeniedPath(policy,relativeFor(target.root,path.join(target.absolute,inside)),true))throw new Error('denied_write_path');
      if(entry.isDirectory())stack.push(inside);
    }
  }
}

export function resolveSafe(policy,input,{write=false,allowMissing=false,allowRoot=false,trash=false}={}) {
  if(typeof input!=='string'||!input||input.includes('\0'))throw new Error('invalid_path');
  const absolute=path.resolve(path.isAbsolute(input)?input:path.join(policy.roots[0],input));
  const root=policy.roots.find(r=>within(r,absolute)); if(!root)throw new Error('outside_roots');
  const relative=relativeFor(root,absolute); if(relative==='.'&&!allowRoot)throw new Error('root_operation_refused');
  // AI-written (Claude): `trash` lets reading and copying reach the trash. Writing there stays refused.
  if(TRASH.test(relative)&&(!trash||write))throw new Error('protected_path');
  if(SECRET.test(relative))throw new Error(write?'protected_path':'sensitive_path');
  if(isDeniedPath(policy,relative,write))throw new Error(write?'denied_write_path':'denied_read_path');
  if(write&&LOCKED.test(relative))throw new Error('protected_path');
  let cursor=root;
  if(relative!=='.')for(const [i,part] of relative.split('/').entries()){
    cursor=path.join(cursor,part);
    try { const st=fs.lstatSync(cursor); if(st.isSymbolicLink())throw new Error('symlink_refused'); if(i<relative.split('/').length-1&&!st.isDirectory())throw new Error('not_a_directory'); }
    catch(e){if(e.code==='ENOENT'&&allowMissing)break;if(e.code==='ENOENT')throw new Error('not_found');throw e;}
  }
  return {root,absolute,relative};
}
// The path checks above and the file operation are separate steps. A command running in the workspace could swap a
// folder for a symlink in between. On Linux the opened descriptor tells where it really points.
const PROC=process.platform==='linux'&&fs.existsSync('/proc/self/fd');
export function assertInside(fd,root){if(PROC&&!within(fs.realpathSync(root),fs.readlinkSync(`/proc/self/fd/${fd}`)))throw new Error('path_changed_during_operation');}
/** Runs a synchronous operation on `absolute` through its opened and verified parent folder. */
export function pinned(root,absolute,operation){
  if(!PROC||!root)return operation(absolute);
  const fd=fs.openSync(path.dirname(absolute),fs.constants.O_RDONLY|fs.constants.O_DIRECTORY);
  try{assertInside(fd,root);return operation(`/proc/self/fd/${fd}/${path.basename(absolute)}`);}finally{fs.closeSync(fd);}
}
export function readRegular(file,maxBytes,root=null) {
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));
  try{if(root)assertInside(fd,root);const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1)throw new Error('regular_single_link_file_required');if(s.size>maxBytes)throw new Error('file_too_large');return fs.readFileSync(fd);}finally{fs.closeSync(fd);}
}
// AI-assisted fix (Claude): replacing a file keeps its permissions (an edited script stays executable).
export function atomicWrite(target,data,{overwrite=false,mode,root=null}={}) {
  return pinned(root,target,file=>{
  if(mode===undefined){mode=0o600;if(overwrite)try{mode=fs.statSync(file).mode&0o777;}catch(e){if(e.code!=='ENOENT')throw e;}}
  const dir=path.dirname(file),tmp=path.join(dir,`.mizan-${process.pid}-${crypto.randomBytes(8).toString('hex')}.tmp`);let fd;
  try{fd=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW??0),mode);fs.fchmodSync(fd,mode);fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    if(overwrite)fs.renameSync(tmp,file);else{fs.linkSync(tmp,file);fs.unlinkSync(tmp);}
    try{const d=fs.openSync(dir,fs.constants.O_RDONLY);fs.fsyncSync(d);fs.closeSync(d);}catch{}
  }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp);}catch{}}
  });
}
/** A few well-known token formats. Files that hold one are not written, shared or copied by the tools. */
export const looksLikeCredential=text=>/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{20,})\b/.test(text);
export const sha256=data=>crypto.createHash('sha256').update(data).digest('hex');
