import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SECRET=/(^|\/)(\.git|\.env(?:\.[^/]+)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(?:rsa|ed25519|ecdsa|dsa)[^/]*|\.ssh|\.aws|\.gnupg|\.kube|\.docker)(\/|$)|\.(?:pem|key|p12|pfx|kdbx)$/i;
export const isSensitivePath=value=>SECRET.test(value);
const LOCKED=/(^|\/)(\.git|\.mizan)(\/|$)|(^|\/)\.mcp\.json$/i;
const within=(a,b)=>{const r=path.relative(a,b);return r===''||(r!=='..'&&!r.startsWith(`..${path.sep}`)&&!path.isAbsolute(r));};
export const relativeFor=(root,file)=>path.relative(root,file).split(path.sep).join('/')||'.';
// AI-assisted change (Claude): deny rules cover whole subtrees. See CREDITS.md.
const TRASH=/(^|\/)\.mizan-trash(\/|$)/i;
function patternRx(pattern){
  const clean=pattern.replace(/^(?:\.?\/)+/,'').replace(/(?:\/\*\*)+\/?$|\/+$/,'');
  let out='^';
  for(let i=0;i<clean.length;i++){
    const c=clean[i];
    if(c==='*'&&clean[i+1]==='*'){i++;if(clean[i+1]==='/'){i++;out+='(?:.*/)?';}else out+='.*';}
    else if(c==='*')out+='[^/]*';
    else if(c==='?')out+='[^/]';
    else out+=c.replace(/[|\\{}()[\]^$+?.]/g,'\\$&');
  }
  return new RegExp(out+'$');
}
export function isDeniedPath(policy,relative,write=false){
  const patterns=write?policy.fs.denyWrite:[...policy.fs.denyRead,...policy.fs.sensitiveGlobs];
  if(!patterns.length)return false;
  const parts=relative.split('/'),prefixes=parts.map((_,i)=>parts.slice(0,i+1).join('/'));
  return patterns.some(pattern=>{const rx=patternRx(pattern);return prefixes.some(prefix=>rx.test(prefix));});
}
// Moving or trashing a directory must not relocate denied descendants out from under their rule.
export function assertMovable(policy,{root,absolute}){
  if(!policy.fs.denyRead.length&&!policy.fs.denyWrite.length&&!policy.fs.sensitiveGlobs.length)return;
  if(!fs.lstatSync(absolute).isDirectory())return;
  const stack=[absolute];let seen=0;
  while(stack.length){
    const dir=stack.pop();
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      if(++seen>policy.fs.maxEntries)throw new Error('subtree_too_large_to_verify');
      const child=path.join(dir,entry.name),relative=relativeFor(root,child);
      if(isDeniedPath(policy,relative,false)||isDeniedPath(policy,relative,true))throw new Error('denied_descendant');
      if(entry.isDirectory())stack.push(child);
    }
  }
}

export function resolveSafe(policy,input,{write=false,allowMissing=false,allowRoot=false}={}) {
  if(typeof input!=='string'||!input||input.includes('\0'))throw new Error('invalid_path');
  const absolute=path.resolve(path.isAbsolute(input)?input:path.join(policy.roots[0],input));
  const root=policy.roots.find(r=>within(r,absolute)); if(!root)throw new Error('outside_roots');
  const relative=relativeFor(root,absolute); if(relative==='.'&&!allowRoot)throw new Error('root_operation_refused');
  if(TRASH.test(relative))throw new Error('protected_path');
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
export const sha256=data=>crypto.createHash('sha256').update(data).digest('hex');
