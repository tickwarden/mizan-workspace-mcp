import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SECRET=/(^|\/)(\.git|\.env(?:\.[^/]+)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|id_(?:rsa|ed25519|ecdsa|dsa)[^/]*|\.ssh|\.aws|\.gnupg|\.kube|\.docker)(\/|$)|\.(?:pem|key|p12|pfx|kdbx)$/i;
export const isSensitivePath=value=>SECRET.test(value);
const LOCKED=/(^|\/)(\.git|\.mizan)(\/|$)|(^|\/)\.mcp\.json$/i;
const within=(a,b)=>{const r=path.relative(a,b);return r===''||(r!=='..'&&!r.startsWith(`..${path.sep}`)&&!path.isAbsolute(r));};
export const relativeFor=(root,file)=>path.relative(root,file).split(path.sep).join('/')||'.';
function patternRx(pattern){let out='^';for(let i=0;i<pattern.length;i++){const c=pattern[i];if(c==='*'){if(pattern[i+1]==='*'){out+='.*';i++;}else out+='[^/]*';}else if(c==='?')out+='[^/]';else out+=c.replace(/[|\\{}()[\]^$+?.]/g,'\\$&');}return new RegExp(out+'$');}
export function isDeniedPath(policy,relative,write=false){const patterns=write?policy.fs.denyWrite:[...policy.fs.denyRead,...policy.fs.sensitiveGlobs];return patterns.some(p=>patternRx(p).test(relative));}

export function resolveSafe(policy,input,{write=false,allowMissing=false,allowRoot=false}={}) {
  if(typeof input!=='string'||!input||input.includes('\0'))throw new Error('invalid_path');
  const absolute=path.resolve(path.isAbsolute(input)?input:path.join(policy.roots[0],input));
  const root=policy.roots.find(r=>within(r,absolute)); if(!root)throw new Error('outside_roots');
  const relative=relativeFor(root,absolute); if(relative==='.'&&!allowRoot)throw new Error('root_operation_refused');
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
export function readRegular(file,maxBytes) {
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1)throw new Error('regular_single_link_file_required');if(s.size>maxBytes)throw new Error('file_too_large');return fs.readFileSync(fd);}finally{fs.closeSync(fd);}
}
export function atomicWrite(file,data,{overwrite=false,mode=0o600}={}) {
  const dir=path.dirname(file),tmp=path.join(dir,`.mizan-${process.pid}-${crypto.randomBytes(8).toString('hex')}.tmp`);let fd;
  try{fd=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW??0),mode);fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    if(overwrite)fs.renameSync(tmp,file);else{fs.linkSync(tmp,file);fs.unlinkSync(tmp);}
    try{const d=fs.openSync(dir,fs.constants.O_RDONLY);fs.fsyncSync(d);fs.closeSync(d);}catch{}
  }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp);}catch{}}
}
export const sha256=data=>crypto.createHash('sha256').update(data).digest('hex');
