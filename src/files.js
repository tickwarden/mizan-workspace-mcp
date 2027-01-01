// The tools that look at and change files of the workspace. They become methods of ToolEngine.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {assertDestination,assertMovable,atomicWrite,looksLikeCredential,pinned,readRegular,relativeFor,resolveSafe,sha256,within} from './paths.js';
import {compileGlob} from './glob.js';
import {RegexSearch} from './regex-search.js';
import {walkWorkspace} from './gitignore.js';
import {imageType,MAX_IMAGE_BYTES} from './image-file.js';
import {listSources,sourceFiles,readSource} from './transfer.js';
import {page} from './excerpt.js';
import {around,cut,freeName,hidden,isText,lines,nameFilter,onlyOne,stamp,utf8} from './util.js';

const present=file=>fs.lstatSync(file,{throwIfNoEntry:false});
const needFolder=file=>{if(!present(path.dirname(file)))throw new Error('folder_not_found: create it, or pass mkdirp:true');};
const lineOf=(text,at)=>{let n=1;for(let i=text.indexOf('\n');i>=0&&i<at;i=text.indexOf('\n',i+1))n++;return n;};
const LETTER='[\\w\\u00c0-\\u024f]';
const wholeWord=pattern=>`(?<!${LETTER})(?:${pattern})(?!${LETTER})`;
const escapeRegex=text=>text.replace(/[\\^$.*+?()[\]{}|]/g,'\\$&');

/** Moves within one root and never replaces an existing destination. */
export function relocate(root,from,to,file=false){pinned(root,from,source=>pinned(root,to,target=>{
 if(file){fs.linkSync(source,target);try{fs.unlinkSync(source);}catch(e){try{fs.unlinkSync(target);}catch{}throw e;}return;}
 try{fs.lstatSync(target);}catch(e){if(e.code!=='ENOENT')throw e;fs.renameSync(source,target);return;}throw new Error('destination_exists');
}));}

/** What a file looks like before and after, only around the changes. */
function places(name,text,changes){
 const shown=changes.slice(0,20).map(({start,end,text:added})=>{
  const from=text.lastIndexOf('\n',start-1)+1;let to=text.indexOf('\n',Math.max(start,end-1));if(to<0)to=text.length;
  const split=part=>part.replace(/\n$/,'').split('\n'),line=lineOf(text,start);let before=split(text.slice(from,Math.max(to,end))),after=split(text.slice(from,start)+added+text.slice(end,Math.max(to,end))),skipped=0;
  while(before.length&&after.length&&before[0]===after[0]){before.shift();after.shift();skipped++;}
  while(before.length&&after.length&&before.at(-1)===after.at(-1)){before.pop();after.pop();}
  const rows=(mark,part)=>[...part.slice(0,20).map(x=>`${mark}${cut(x,200)}`),...(part.length>20?[`${mark}… ${part.length-20} more lines`]:[])];
  return[`@@ ${name}:${line+skipped} @@`,...rows('-',before),...rows('+',after)].join('\n');
 });
 return[...shown,...(changes.length>20?[`… ${changes.length-20} more places in ${name}`]:[])];
}
const applied=(text,changes)=>{let out='',at=0;for(const change of changes){out+=text.slice(at,change.start)+change.text;at=change.end;}return out+text.slice(at);};
/** The part of the text that lines `first` to `last` take up. */
function lineRange(text,first,last){
 const all=lines(text),count=all.length;if(last<first)throw new Error('end_line_is_before_start_line');if(first>count||last>count)throw new Error(`line_out_of_range: the file has ${count} lines`);
 const start=all.slice(0,first-1).join('').length;return{start,end:start+all.slice(first-1,last).join('').length};
}
const MAX_MATCHES=10_000;
/** Where one edit changes the text, as {start,end,text}. */
async function changesOf(text,edit){
 const{old_str,new_str,replace_all=false,regex=false,ignore_space=false,occurrence,place='replace',start_line,end_line=start_line}=edit;let found;
 if(start_line!==undefined){
  if(old_str!==undefined)throw new Error('choose_one_of: old_str, start_line');if(!edit.if_hash)throw new Error('if_hash_required_for_line_numbers');
  const{start,end}=lineRange(text,start_line,end_line),broken=new_str===''||new_str.endsWith('\n')?new_str:`${new_str}\n`;
  if(place==='before')return[{start,end:start,text:broken}];
  if(place==='after')return[{start:end,end,text:text[end-1]==='\n'?broken:`\n${new_str}`}];
  return[{start,end,text:text[end-1]==='\n'?broken:new_str}];
 }
 if(end_line!==undefined)throw new Error('start_line_required');if(old_str===undefined)throw new Error('old_str_or_start_line_required');
 if(!old_str)throw new Error('old_text_not_found');
 if(regex){const search=new RegexSearch(old_str,'gm');try{found=await search.replacements(text,new_str,MAX_MATCHES+1);}finally{await search.close();}
  // AI-assisted fix (Claude): refuse instead of silently replacing only the first matches.
  if(found.length>MAX_MATCHES)throw new Error(`too_many_matches: more than ${MAX_MATCHES}; narrow the pattern`);}
 else if(ignore_space){const parts=old_str.trim().split(/\s+/).filter(Boolean);if(!parts.length)throw new Error('old_text_not_found');found=[...text.matchAll(new RegExp(parts.map(escapeRegex).join('\\s+'),'g'))].map(m=>({start:m.index,end:m.index+m[0].length,text:new_str}));}
 else{found=[];for(let at=text.indexOf(old_str);at>=0;at=text.indexOf(old_str,at+old_str.length))found.push({start:at,end:at+old_str.length,text:new_str});}
 if(!found.length)throw new Error('old_text_not_found');
 if(occurrence!==undefined){if(occurrence>found.length)throw new Error(`occurrence_not_found: there are ${found.length} matches`);found=[found[occurrence-1]];}
 else if(found.length>1&&!replace_all)throw new Error(`old_text_ambiguous: ${found.length} matches, in lines ${found.slice(0,8).map(x=>lineOf(text,x.start)).join(', ')}`);
 return place==='replace'?found:found.map(x=>place==='before'?{...x,end:x.start}:{...x,start:x.end});
}

export const fileTools={
 _walk({root,absolute},respectGitignore,{depth,max=this.policy.fs.maxEntries}={}){return walkWorkspace(root,absolute,max,{respectGitignore,depth,skip:file=>hidden(this.policy,relativeFor(root,file))});},
 /** The bytes of a file, or null when there is none. */
 _content(r){const st=present(r.absolute);if(!st)return null;if(!st.isFile()||st.nlink!==1)throw new Error('regular_file_required');return readRegular(r.absolute,this.policy.fs.maxReadBytes,r.root);},
 _checkContent(data){if(data.length>this.policy.fs.maxWriteBytes)throw new Error('write_too_large');if(looksLikeCredential(data.toString('latin1')))throw new Error('possible_secret_detected');},
 /** Writes a file and notes it in the journal of the running step. */
 _store(note,r,data,old,mode){atomicWrite(r.absolute,data,{overwrite:old!==null,root:r.root,mode});note({kind:'write',path:r.absolute,old,created:old===null,afterHash:sha256(data)});},
 /** Files that other tools write on the side follow the rules of mizan_write. */
 _saveTo(input,data,context={}){
  this._require('mizan_write');const session=context.session??this.session,guardSession=context.guardSession??this.guardSession;this._checkTaint('mizan_write',{path:input},session,guardSession);
  const r=resolveSafe(this.policy,input,{write:true,allowMissing:true}),bytes=Buffer.from(data);this._checkContent(bytes);needFolder(r.absolute);
  this._step('mizan_write',note=>this._store(note,r,bytes,this._content(r)));return{path:r.relative,bytes:bytes.length};
 },
 /** Creates a folder with its parents and returns the ones that are new, the outermost first. */
 _folders(root,absolute){
  const missing=[];for(let at=absolute;within(root,at)&&!present(at);at=path.dirname(at))missing.unshift(at);
  fs.mkdirSync(absolute,{recursive:true,mode:0o700});return missing;
 },

 _mizan_list({path:input='.',offset=0,depth=1,details=false,sort='name',pattern,type,respect_gitignore=false}){
  const r=resolveSafe(this.policy,input,{allowRoot:true});if(!fs.statSync(r.absolute).isDirectory())throw new Error('not_a_directory');
  const scan=this._walk(r,respect_gitignore,{depth,...(depth===1?{max:Infinity}:{})}),matches=pattern===undefined?null:nameFilter([pattern]);
  let rows=scan.items.map(file=>({file,folder:scan.folders.has(file),name:relativeFor(r.absolute,file)}));
  if(type)rows=rows.filter(x=>x.folder===(type==='folder'));if(matches)rows=rows.filter(x=>matches(x.name));
  return{...this._rows(rows,{offset,details,sort,key:'entries'}),...(scan.partial?{partial:true}:{})};
 },
 /** Files as names, or with size and date. Names of folders end with "/". */
 _rows(rows,{offset=0,details=false,sort='name',key}){
  if(details||sort!=='name')rows=rows.map(x=>{const st=present(x.file);return{...x,bytes:x.folder?0:st?.size??0,time:st?.mtimeMs??0};});
  const name=x=>x.folder?`${x.name}/`:x.name,byName=(a,b)=>name(a)<name(b)?-1:1;rows.sort(sort==='size'?(a,b)=>b.bytes-a.bytes||byName(a,b):sort==='newest'?(a,b)=>b.time-a.time||byName(a,b):byName);
  const{shown,rest}=page(rows.map(x=>details?{name:name(x),...(x.folder?{}:{bytes:x.bytes}),modified:stamp(x.time)}:name(x)),{offset});return{[key]:shown,...rest};
 },
 _mizan_read({path:input,paths,...options}){
  if(input!==undefined&&paths)throw new Error('choose_one_of: path, paths');const names=paths??(input===undefined?null:[input]);if(!names)throw new Error('path_required');
  let room=this.policy.tools.maxResultChars;if(names.length===1)return this._readOne(names[0],options,room);
  // Short files leave their share of the room to the ones after them. Pictures follow their own heading.
  const content=[];let parts=[],pictureRoom=MAX_IMAGE_BYTES;
  const flush=()=>{if(parts.length)content.push({type:'text',text:parts.join('\n\n')});parts=[];};
  for(const[i,name]of names.entries()){
   let text,picture;
   try{
    const value=this._readOne(name,options,Math.max(200,Math.floor(room/(names.length-i))),pictureRoom);
    if(value?.content){[{text},picture]=value.content;pictureRoom-=Buffer.byteLength(picture.data,'base64');}
    else text=typeof value==='string'?value:JSON.stringify(value);
   }catch(e){text=`ERROR: ${e.message}`;}
   room-=text.length;parts.push(`=== ${name} ===\n${text}`);if(picture){flush();content.push(picture);}
  }
  if(!content.length)return parts.join('\n\n');
  flush();return{content};
 },
 _readOne(input,{start_line=1,end_line,start_char=0,tail,find,context=2,numbers=false,encoding='utf8',info=false},max,pictureRoom=MAX_IMAGE_BYTES){
  const r=this._readable(input),bytes=readRegular(r.absolute,this.policy.fs.maxReadBytes,r.root),hash=sha256(bytes);
  if(info){const st=fs.statSync(r.absolute),text=isText(bytes);return{path:r.relative,bytes:bytes.length,...(text?{lines:lines(bytes.toString('utf8')).length}:{}),text,modified:stamp(st.mtimeMs),executable:(st.mode&0o100)!==0,sha256:hash};}
  const mimeType=encoding==='utf8'?imageType(bytes):null;
  if(mimeType){
   if(bytes.length>pictureRoom)throw new Error('image_too_large: make a smaller copy, or read it with encoding base64 in parts');
   return{content:[{type:'text',text:`${r.relative}: ${mimeType}, ${bytes.length} bytes\n[sha256=${hash}]`},{type:'image',mimeType,data:bytes.toString('base64')}]};
  }
  if(encoding==='base64'||encoding==='hex'){const whole=bytes.toString(encoding),part=whole.slice(start_char,start_char+Math.floor(max/4)*4),next=start_char+part.length;return`${part}\n${next<whole.length?`[characters ${start_char}-${next-1} of ${whole.length}; go on with start_char:${next}]\n`:''}[sha256=${hash}]`;}
  const all=lines(encoding==='latin1'?bytes.toString('latin1'):encoding==='utf16le'?bytes.toString('utf16le').replace(/^\ufeff/,''):utf8(bytes));
  if(find!==undefined)return`${around(all,find,context,max)}\n[sha256=${hash}]`;
  if(tail!==undefined)start_line=Math.max(1,all.length-tail+1);
  const wanted=all.slice(start_line-1,end_line??all.length);if(start_char&&wanted.length)wanted[0]=wanted[0].slice(start_char);
  if(numbers)for(let i=0;i<wanted.length;i++)wanted[i]=`${start_line+i}\t${wanted[i]}`;
  let text='',shown=0,note='';while(shown<wanted.length&&text.length+wanted[shown].length<=max)text+=wanted[shown++];
  if(shown<wanted.length){const next=start_line+shown;if(shown)note=`[lines ${start_line}-${next-1} of ${all.length}; go on with start_line:${next}]\n`;else{text=wanted[0].slice(0,max);note=`[a part of line ${next} of ${all.length}; go on with start_line:${next}, start_char:${start_char+max}]\n`;}}
  else if(tail!==undefined&&start_line>1)note=`[lines ${start_line}-${all.length} of ${all.length}]\n`;
  return`${text}\n${note}[sha256=${hash}]`;
 },
 _mizan_write({path:input,content,overwrite=false,if_hash,mkdirp=false,append=false,insert_line,encoding='utf8',executable,skip_existing=false,dry_run=false}){
  onlyOne({overwrite,append,insert_line},'overwrite','append','insert_line');const r=resolveSafe(this.policy,input,{write:true,allowMissing:true});
  let data=Buffer.from(content,encoding);if(encoding==='base64'&&data.toString('base64').replace(/=+$/,'')!==content.replace(/\s+/g,'').replace(/=+$/,''))throw new Error('invalid_base64');
  if(data.length>this.policy.fs.maxWriteBytes)throw new Error('write_too_large');
  const old=this._content(r);if(old&&skip_existing)return{path:r.relative,skipped:true,sha256:sha256(old)};
  if(append||insert_line!==undefined){
   resolveSafe(this.policy,input,{allowMissing:true});if(old&&if_hash&&sha256(old)!==if_hash)throw new Error('hash_precondition_required_or_mismatch');
   if(append)data=Buffer.concat([old??Buffer.alloc(0),data]);
   else{const all=old?.length?lines(utf8(old)):[],text=utf8(data);if(insert_line>all.length+1)throw new Error(`insert_line_out_of_range: the file has ${all.length} lines`);
    if(insert_line>all.length&&all.length&&!all.at(-1).endsWith('\n'))all[all.length-1]+='\n';all.splice(insert_line-1,0,text.endsWith('\n')||!text?text:`${text}\n`);data=Buffer.from(all.join(''));}
  }else{
   if(old&&!overwrite)throw new Error('already_exists');if(old&&(!if_hash||sha256(old)!==if_hash))throw new Error('hash_precondition_required_or_mismatch');if(!old&&overwrite)throw new Error('cannot_overwrite_missing_file');
  }
  this._checkContent(data);const result={path:r.relative,bytes:data.length,sha256:sha256(data),overwrote:old!==null};
  if(!mkdirp)needFolder(r.absolute);if(dry_run)return{dry_run:true,...result};
  let mode;if(executable!==undefined){mode=old?fs.statSync(r.absolute).mode&0o777:0o600;mode=executable?mode|0o100:mode&~0o111;}
  this._step('mizan_write',note=>{if(mkdirp){const dirs=this._folders(r.root,path.dirname(r.absolute));if(dirs.length)note({kind:'mkdir',dirs});}this._store(note,r,data,old,mode);});return result;
 },
 async _mizan_edit({edits,dry_run=false,show=false}){
  const files=new Map(),seen=[];
  for(const[i,edit]of edits.entries())try{
   // Reading is part of it: the errors and the preview tell what the file says.
   resolveSafe(this.policy,edit.path);const r=resolveSafe(this.policy,edit.path,{write:true});let file=files.get(r.absolute);
   if(!file){const before=readRegular(r.absolute,this.policy.fs.maxReadBytes,r.root);files.set(r.absolute,file={r,before,text:utf8(before)});}
   if(edit.if_hash&&sha256(file.before)!==edit.if_hash)throw new Error('hash_mismatch');
   const changes=await changesOf(file.text,edit);if(dry_run||show)seen.push(...places(r.relative,file.text,changes));file.text=applied(file.text,changes);
  }catch(e){if(edits.length>1)e.message+=` (edits[${i}], ${edit.path})`;throw e;}
  const plan=[...files.values()].map(x=>({...x,after:Buffer.from(x.text)})),names=plan.map(x=>x.r.relative),diff=()=>cut(seen.join('\n'),6000);
  for(const{after}of plan)if(after.length>this.policy.fs.maxWriteBytes||looksLikeCredential(after.toString('latin1')))throw new Error('write_limit_or_possible_secret');
  if(dry_run)return{dry_run:true,files:names,diff:diff()};
  this._step('mizan_edit',note=>{for(const{r,before,after}of plan){if(!readRegular(r.absolute,this.policy.fs.maxReadBytes,r.root).equals(before))throw new Error('concurrent_change');this._store(note,r,after,before);}});
  return{updated:names,...(show?{diff:diff()}:{})};
 },
 _mizan_mkdir({path:input,paths,unique=false,like,gitkeep=false,must_be_new=false,dry_run=false}){
  if(input!==undefined&&paths)throw new Error('choose_one_of: path, paths');const names=paths??(input===undefined?null:[input]);if(!names)throw new Error('path_required');
  const model=like===undefined?null:resolveSafe(this.policy,like,{allowRoot:true}),inner=model?this._walk(model,true):null;if(model&&!fs.statSync(model.absolute).isDirectory())throw new Error('not_a_directory');
  const targets=names.map(name=>resolveSafe(this.policy,unique?`${name.replace(/\/+$/,'')}-${crypto.randomBytes(4).toString('hex')}`:name,{write:true,allowMissing:true}));
  for(const r of targets){const st=present(r.absolute);if(st&&!st.isDirectory())throw new Error('a_file_is_in_the_way');if(st&&must_be_new)throw new Error(`already_exists: ${r.relative}`);if(model&&within(model.absolute,r.absolute))throw new Error('destination_inside_source');}
  const all=targets.flatMap(r=>[r,...(inner?[...inner.folders].map(dir=>resolveSafe(this.policy,path.join(r.absolute,path.relative(model.absolute,dir)),{write:true,allowMissing:true})):[])]);
  const created=targets.map(r=>r.relative),result={[dry_run?'would_create':'created']:paths?created:created[0],...(inner?{subfolders:inner.folders.size,...(inner.partial?{partial:true}:{})}:{})};if(dry_run)return{dry_run:true,...result};
  this._step('mizan_mkdir',note=>{for(const r of all){const dirs=this._folders(r.root,r.absolute);if(dirs.length)note({kind:'mkdir',dirs});}
   if(gitkeep)for(const r of all)if(!fs.readdirSync(r.absolute).length)this._store(note,{...r,absolute:path.join(r.absolute,'.gitkeep')},Buffer.alloc(0),null);});
  return result;
 },
 _mizan_move({from,to,moves,copy=false,mkdirp=false,overwrite=false,rename_existing=false,dry_run=false}){
  if(moves&&(from!==undefined||to!==undefined))throw new Error('choose_one_of: from and to, moves');if(!moves&&(from===undefined||to===undefined))throw new Error('from_and_to_required');
  onlyOne({overwrite,rename_existing},'overwrite','rename_existing');const planned=new Set();
  const plan=(moves??[{from,to}]).map(row=>{
   const a=copy?this._readable(row.from):resolveSafe(this.policy,row.from,{write:true});let b=resolveSafe(this.policy,row.to,{write:true,allowMissing:true});
   if(a.root!==b.root&&!copy)throw new Error('cross_root_move_refused');assertMovable(this.policy,a);const st=fs.lstatSync(a.absolute);if(st.isSymbolicLink())throw new Error('symlink_refused');
   if(st.isDirectory()&&within(a.absolute,b.absolute))throw new Error('destination_inside_source');
   const taken=file=>planned.has(file)||Boolean(present(file));if(rename_existing&&taken(b.absolute))b=resolveSafe(this.policy,freeName(b.absolute,taken),{write:true,allowMissing:true});
   if(planned.has(b.absolute)||!overwrite&&present(b.absolute))throw new Error('destination_exists');
   assertDestination(this.policy,a,b);if(!mkdirp)needFolder(b.absolute);planned.add(b.absolute);return{a,b,file:st.isFile()};
  }),done=plan.map(({a,b})=>({from:a.relative,to:b.relative})),result={...(moves?{[copy?'copied':'moved']:done}:done[0]),...(copy&&!moves?{copied:true}:{})};if(dry_run)return{dry_run:true,...result};
  this._step('mizan_move',note=>{for(const{a,b,file}of plan){
   if(mkdirp){const dirs=this._folders(b.root,path.dirname(b.absolute));if(dirs.length)note({kind:'mkdir',dirs});}
   if(overwrite&&present(b.absolute))note({kind:'trash',root:b.root,id:this._toTrash(b).id});
   if(copy){this._copy(a,b);note({kind:'copy',path:b.absolute});}else{relocate(a.root,a.absolute,b.absolute,file);note({kind:'move',path:b.absolute,moveFrom:a.absolute});}
  }});
  return result;
 },
  /** Copies a file or a folder with everything in it that is a plain file. Never replaces anything. */
 _copy(a,b){
  const files=[],folders=[''],limit=64*1024*1024;let bytes=0,seen=0;const single=fs.lstatSync(a.absolute).isFile(),targetExisted=Boolean(present(b.absolute));
  // AI-assisted fix (Claude): like a move, a copy keeps names, so .git and .env inside a folder stay hidden at
  // the destination and are copied. Deny rules, links on the way and hard-linked files are still refused.
  const sourceCheck=absolute=>resolveSafe(this.policy,absolute,{allowMissing:true,trash:true,allowSensitive:true});
  const targetCheck=absolute=>{const checked=resolveSafe(this.policy,absolute,{write:true,allowMissing:true,allowSensitive:true,allowLocked:true});if(checked.root!==b.root||checked.absolute!==absolute)throw new Error('cross_root_copy_refused');};
  const inspect=(absolute)=>{const st=fs.lstatSync(absolute);if(st.isSymbolicLink())throw new Error('symlink_refused');if(st.isFile()&&st.nlink!==1)throw new Error('regular_single_link_file_required');return st;};
  if(single){sourceCheck(a.absolute);targetCheck(b.absolute);inspect(a.absolute);files.push('');}
  else for(let i=0;i<folders.length;i++){
   const folder=path.join(a.absolute,folders[i]);sourceCheck(folder);targetCheck(path.join(b.absolute,folders[i]));
   for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
    if(++seen>this.policy.fs.maxEntries)throw new Error('folder_too_large_to_copy');const inside=path.join(folders[i],entry.name),source=path.join(a.absolute,inside),target=path.join(b.absolute,inside);
    // AI-assisted fix (Claude): links and special files in a folder are left out, not a reason to refuse the copy.
    if(!entry.isDirectory()&&!entry.isFile())continue;
    sourceCheck(source);targetCheck(target);const st=inspect(source);
    if(st.isDirectory())folders.push(inside);else files.push(inside);
   }
  }
  for(const inside of files)bytes+=inspect(path.join(a.absolute,inside)).size;if(bytes>limit)throw new Error('more_than_64_mb_to_copy');
  try{
   if(!single)for(const inside of folders)pinned(b.root,path.join(b.absolute,inside),dir=>fs.mkdirSync(dir,{mode:0o700}));
   for(const inside of files)pinned(a.root,path.join(a.absolute,inside),source=>pinned(b.root,path.join(b.absolute,inside),target=>{const st=inspect(source);if(!st.isFile())throw new Error('path_changed_during_operation');fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);}));
  }catch(e){if(!targetExisted)fs.rmSync(b.absolute,{recursive:true,force:true});throw e;}
 },
 _mizan_transfer_file({action='copy',source_path,dest_path,overwrite=false,if_hash,max_bytes,mkdirp=false,pattern,newest=false,source_hash,rename_existing=false,skip_same=false,dry_run=false}){
  const{sources}=this.policy.transfer;if(action==='sources')return{sources:listSources(sources,{pattern}),max_bytes:this.policy.fs.maxWriteBytes};
  if(!dest_path||!source_path&&!pattern)throw new Error('dest_path and either source_path or pattern required');if(source_path&&pattern)throw new Error('choose_one_of: source_path, pattern');onlyOne({overwrite,rename_existing},'overwrite','rename_existing');
  if(pattern&&overwrite&&!newest)throw new Error('overwrite_needs_one_file: use source_path, or pattern with newest:true');if(source_hash&&pattern&&!newest)throw new Error('source_hash_needs_one_file');
  let found=[{input:source_path,to:dest_path}];if(pattern){found=sourceFiles(sources,pattern,{newest}).map(x=>({input:x.file,to:path.join(dest_path,x.relative)}));if(!found.length)throw new Error('source_not_found');mkdirp=true;}
  const plan=found.map(({input,to})=>{
   const source=readSource(sources,input,Math.min(max_bytes??Infinity,this.policy.fs.maxWriteBytes)),hash=sha256(source.bytes);if(source_hash&&hash!==source_hash)throw new Error('source_hash_mismatch');
   let r=resolveSafe(this.policy,to,{write:true,allowMissing:true});let old=this._content(r);const same=old&&skip_same&&sha256(old)===hash;
   if(old&&!same){if(rename_existing){r=resolveSafe(this.policy,freeName(r.absolute,present),{write:true,allowMissing:true});old=null;}else if(!overwrite)throw new Error(`destination_exists: ${r.relative}`);else if(sha256(old)!==if_hash)throw new Error('hash_precondition_required_or_mismatch');}
   if(!old&&overwrite)throw new Error('cannot_overwrite_missing_file');if(!mkdirp)needFolder(r.absolute);
   return{r,old,same,bytes:source.bytes,row:{path:r.relative,bytes:source.bytes.length,sha256:hash,overwrote:old!==null&&!same,...(same?{skipped:'same content'}:{})}};
  });
  if(!dry_run)this._step('mizan_transfer_file',note=>{for(const{r,old,same,bytes}of plan){if(same)continue;if(mkdirp){const dirs=this._folders(r.root,path.dirname(r.absolute));if(dirs.length)note({kind:'mkdir',dirs});}this._store(note,r,bytes,old);}});
  const flag=dry_run?{dry_run:true}:{copied:true};return pattern?{...flag,files:plan.map(({row:{overwrote,...row}})=>row)}:{...flag,...plan[0].row,...(plan[0].same?{copied:false}:{})};
 },

 _mizan_glob({pattern,path:input='.',max_results=100,respect_gitignore=true,exclude,sort='name',details=false,count=false,larger_than,newer_than_hours}){
  if(!pattern||pattern.length>500)throw new Error('pattern_too_long');
  const r=resolveSafe(this.policy,input,{allowRoot:true}),matches=compileGlob(pattern,{ignoreCase:true}),left=nameFilter(exclude),scan=this._walk(r,respect_gitignore),newer=newer_than_hours===undefined?null:Date.now()-newer_than_hours*3_600_000;
  const rows=scan.items.map(file=>({file,folder:scan.folders.has(file),name:relativeFor(r.root,file)})).filter(x=>(matches(x.name)||!pattern.includes('/')&&matches(path.basename(x.file)))&&!left(x.name)).filter(x=>{if(larger_than===undefined&&newer===null)return true;const st=present(x.file);return st&&!x.folder&&(larger_than===undefined||st.size>larger_than)&&(newer===null||st.mtimeMs>=newer);});
  if(count){const types={};let bytes=0,folders=0;for(const x of rows)if(x.folder)folders++;else{const type=path.extname(x.name).toLowerCase()||'(none)';types[type]=(types[type]??0)+1;bytes+=present(x.file)?.size??0;}return{files:rows.length-folders,folders,bytes,types:Object.fromEntries(Object.entries(types).sort((a,b)=>b[1]-a[1]).slice(0,40)),partial:scan.partial};}
  // AI-assisted fix (Claude): sort everything before cutting, else the first results depend on the walk order.
  const total=rows.length,limit=Math.min(max_results,500);
  const answer=this._rows(rows,{details,sort,key:'results'}),results=answer.results.slice(0,limit);return{results,partial:scan.partial||results.length<total};
 },
 async _mizan_search({pattern,path:input='.',fixed=true,case_sensitive=false,max_results=50,respect_gitignore=true,glob,exclude,context=0,files_only=false,count=false,whole_word=false}){
  if(!pattern||pattern.length>2000)throw new Error('invalid_pattern');onlyOne({files_only,count},'files_only','count');
  const r=resolveSafe(this.policy,input,{allowRoot:true}),fold=text=>case_sensitive?text:text.toLowerCase(),needle=fold(pattern),wanted=glob===undefined?()=>true:nameFilter([glob]),left=nameFilter(exclude);
  const budget=Date.now()+5000,limit=Math.min(max_results,500),scan=this._walk(r,respect_gitignore),found=[];let visited=0,total=0;
  const regex=fixed&&!whole_word?null:new RegexSearch(whole_word?wholeWord(fixed?escapeRegex(pattern):pattern):pattern,case_sensitive?'':'i');
  try{for(const file of scan.items){
   if(found.length>=limit||Date.now()>budget)break;if(scan.folders.has(file))continue;const rel=relativeFor(r.root,file);if(!wanted(rel)||left(rel))continue;if(++visited%50===0)await new Promise(setImmediate);
   let content;try{content=utf8(readRegular(file,this.policy.fs.maxReadBytes,r.root));}catch{continue;}
   const most=count?Infinity:files_only?1:limit-found.length,rows=[];let all;
   if(regex)rows.push(...await regex.match(content,most));
   else{if(!fold(content).includes(needle))continue;all=content.split(/\r?\n/);for(const[i,line]of all.entries()){const at=fold(line).indexOf(needle);if(at>=0){rows.push({line:i+1,text:line.slice(Math.max(0,at-60),at+140)});if(rows.length>=most)break;}}}
   if(!rows.length)continue;total+=rows.length;if(files_only)found.push(rel);else if(count)found.push({path:rel,lines:rows.length});
   else{if(context)all??=content.split(/\r?\n/);for(const row of rows)found.push({path:rel,...row,...(context?{before:all.slice(Math.max(0,row.line-1-context),row.line-1).map(x=>cut(x,200)),after:all.slice(row.line,row.line+context).map(x=>cut(x,200))}:{})});}
  }}finally{await regex?.close();}
  const{shown}=page(found,{max:this.policy.tools.maxResultChars});return{[files_only?'files':count?'counts':'matches']:shown,...(count?{total}:{}),partial:found.length>=limit||shown.length<found.length||Date.now()>budget||scan.partial};
 },
};
