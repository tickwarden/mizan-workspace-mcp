import fs from 'node:fs';
import path from 'node:path';
import {readRegular,within,isSensitivePath,looksLikeCredential} from './paths.js';
import {nameFilter} from './util.js';

const MAX_LISTED=200,MAX_COPIED=100;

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
/** The files of one source folder, as far as 5000 entries. Folders of other users that cannot be read are left out. */
function* walk(root,state){
 const folders=[''];let seen=0;
 while(folders.length){
  const folder=folders.shift();let entries;try{entries=fs.readdirSync(path.join(root,folder),{withFileTypes:true});}catch{continue;}
  for(const entry of entries){
   const relative=folder?`${folder}/${entry.name}`:entry.name;if(++seen>5000){state.partial=true;return;}if(isSensitivePath(relative))continue;
   if(entry.isDirectory())folders.push(relative);else if(entry.isFile())try{const st=fs.statSync(path.join(root,relative));yield{relative,file:path.join(root,relative),bytes:st.size,time:st.mtimeMs};}catch{}
  }
 }
}
/** What can be copied: without this list the model could only guess file names outside the workspace. */
export function listSources(sources,{pattern}={}){
 const wanted=pattern===undefined?()=>true:nameFilter([pattern]);
 return sources.map(root=>{const state={partial:false},files=[];for(const{relative,bytes}of walk(root,state)){if(!wanted(relative))continue;if(files.length>=MAX_LISTED){state.partial=true;break;}files.push({path:relative,bytes});}return{path:root,files,partial:state.partial};});
}
/** The files of all sources that match, or only the latest one. */
export function sourceFiles(sources,pattern,{newest=false}={}){
 const wanted=nameFilter([pattern]),found=sources.flatMap(root=>[...walk(root,{})]).filter(x=>wanted(x.relative)).sort((a,b)=>b.time-a.time);
 if(newest)return found.slice(0,1);if(found.length>MAX_COPIED)throw new Error(`too_many_matches: ${found.length}, at most ${MAX_COPIED}`);return found;
}
export function readSource(sources,input,maxBytes){
 const source=locate(sources,input),bytes=readRegular(source.file,maxBytes,source.root);if(looksLikeCredential(bytes.toString('latin1')))throw new Error('possible_secret_detected');return{...source,bytes};
}
