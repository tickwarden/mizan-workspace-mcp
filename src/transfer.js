import fs from 'node:fs';
import path from 'node:path';
import {resolveSafe,atomicWrite,readRegular,sha256,within,isSensitivePath,looksLikeCredential} from './paths.js';

const MAX_LISTED=200;

/** Finds the file in one of the folders of `transfer.sources`. No part of the path may be a symlink. */
function locate(sources,input){
 const absolute=path.isAbsolute(input),choices=sources.map(root=>({root,file:absolute?path.resolve(input):path.resolve(root,input)})).filter(({root,file})=>file!==root&&within(root,file));
 if(!choices.length)throw new Error('source_not_allowlisted');
 for(const {root,file} of choices){
  const relative=path.relative(root,file).split(path.sep).join('/');if(isSensitivePath(relative))throw new Error('source_sensitive_path');
  let at=root,st=null;
  for(const part of relative.split('/')){at=path.join(at,part);try{st=fs.lstatSync(at);}catch(e){if(e.code!=='ENOENT'&&e.code!=='ENOTDIR')throw e;st=null;break;}if(st.isSymbolicLink())throw new Error('source_symlink_refused');}
  if(!st)continue;if(!st.isFile())throw new Error('source_regular_file_required');return{root,file};
 }
 throw new Error('source_not_found');
}
/** What can be copied: without this list the model could only guess file names outside the workspace. */
export function listSources(sources){
 return sources.map(root=>{
  const files=[],folders=[''];let partial=false,seen=0;
  while(folders.length&&!partial){
   const folder=folders.shift();let entries;try{entries=fs.readdirSync(path.join(root,folder),{withFileTypes:true});}catch{continue;}
   for(const entry of entries){
    const relative=folder?`${folder}/${entry.name}`:entry.name;if(++seen>5000||files.length>=MAX_LISTED){partial=true;break;}
    if(isSensitivePath(relative))continue;
    if(entry.isDirectory())folders.push(relative);else if(entry.isFile())try{files.push({path:relative,bytes:fs.statSync(path.join(root,relative)).size});}catch{}
   }
  }
  return{path:root,files,partial};
 });
}
/** Copies one file into the workspace. Returns the result and the entry for the undo journal. */
export function transferFile(policy,{source_path,dest_path,overwrite=false,if_hash,max_bytes,mkdirp=false}){
 if(!source_path||!dest_path)throw new Error('source_path_and_dest_path_required');
 const source=locate(policy.transfer.sources,source_path),bytes=readRegular(source.file,Math.min(max_bytes??Infinity,policy.fs.maxWriteBytes),source.root);
 if(looksLikeCredential(bytes.toString('latin1')))throw new Error('possible_secret_detected');
 const dest=resolveSafe(policy,dest_path,{write:true,allowMissing:true});if(mkdirp)fs.mkdirSync(path.dirname(dest.absolute),{recursive:true,mode:0o700});
 let old=null;try{old=readRegular(dest.absolute,policy.fs.maxReadBytes,dest.root);}catch(e){if(e.code!=='ENOENT')throw e;}
 if(old&&!overwrite)throw new Error('destination_exists');
 if(old&&sha256(old)!==if_hash)throw new Error('hash_precondition_required_or_mismatch');
 if(!old&&overwrite)throw new Error('cannot_overwrite_missing_file');
 const hash=sha256(bytes);atomicWrite(dest.absolute,bytes,{overwrite:Boolean(old),root:dest.root});
 return{result:{copied:true,path:dest.relative,bytes:bytes.length,sha256:hash,overwrote:Boolean(old)},undo:{path:dest.absolute,old,created:!old,afterHash:hash}};
}
