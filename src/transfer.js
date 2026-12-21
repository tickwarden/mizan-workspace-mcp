import fs from 'node:fs';
import path from 'node:path';
import {resolveSafe,atomicWrite,sha256} from './paths.js';

const within=(base,target)=>{const rel=path.relative(base,target);return rel===''||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith(`..${path.sep}`));};
function sourceFor(policy,input){if(typeof input!=='string'||!path.isAbsolute(input))throw new Error('source_path_must_be_absolute');const candidate=path.resolve(input),root=policy.transfer.sources.find(x=>within(x,candidate)&&x!==candidate);if(!root)throw new Error('source_not_allowlisted');const rel=path.relative(root,candidate).split(path.sep).filter(Boolean);let current=root;for(let i=0;i<rel.length;i++){current=path.join(current,rel[i]);const st=fs.lstatSync(current);if(st.isSymbolicLink())throw new Error('source_symlink_refused');if(i<rel.length-1&&!st.isDirectory())throw new Error('source_parent_not_directory');if(i===rel.length-1&&!st.isFile())throw new Error('source_regular_file_required');}return{root,candidate};}
function readSource(policy,input,maxBytes){const {candidate}=sourceFor(policy,input);let fd;try{fd=fs.openSync(candidate,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1)throw new Error('source_regular_unlinked_file_required');if(st.size>maxBytes)throw new Error('source_too_large');const bytes=fs.readFileSync(fd);if(bytes.length>maxBytes)throw new Error('source_too_large');return bytes;}finally{if(fd!==undefined)fs.closeSync(fd);}}

export function transferFile(policy,{action='copy',source_path,dest_path,overwrite=false,if_hash,max_bytes,mkdirp=false}){
 if(action==='sources')return{sources:policy.transfer.sources.map((root,index)=>({id:`source-${index+1}`,path:root}))};
 if(action!=='copy')throw new Error('invalid_transfer_action');if(!policy.fs.allowWrite)throw new Error('write_disabled');
 const limit=Math.min(Number.isSafeInteger(max_bytes)?max_bytes:64*1024*1024,64*1024*1024,policy.fs.maxWriteBytes);if(limit<1)throw new Error('invalid_max_bytes');
 const bytes=readSource(policy,source_path,limit);const dest=resolveSafe(policy,dest_path,{write:true,allowMissing:true});if(mkdirp)fs.mkdirSync(path.dirname(dest.absolute),{recursive:true,mode:0o700});
 let old=null,exists=false;try{const st=fs.lstatSync(dest.absolute);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('destination_regular_file_required');old=fs.readFileSync(dest.absolute);exists=true;}catch(e){if(e.code!=='ENOENT')throw e;}
 if(exists&&!overwrite)throw new Error('destination_exists');if(exists&&(!if_hash||sha256(old)!==if_hash))throw new Error('hash_precondition_required_or_mismatch');if(!exists&&overwrite)throw new Error('cannot_overwrite_missing_file');
 const hash=sha256(bytes);atomicWrite(dest.absolute,bytes,{overwrite:exists});return{copied:true,path:dest.relative,bytes:bytes.length,sha256:hash,overwrote:exists};
}
