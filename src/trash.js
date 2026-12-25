// The trash of every root and the journal behind mizan_undo. They become methods of ToolEngine.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {assertDestination,assertMovable,atomicWrite,pinned,readRegular,relativeFor,resolveSafe,sha256,stateDirectory} from './paths.js';
import {relocate} from './files.js';
import {page} from './excerpt.js';
import {cut,hidden,isText,nameFilter,onlyOne,since as timeOf,stamp} from './util.js';

const MAX_STEPS=50,MAX_JOURNAL_BYTES=8*1024*1024,DAY=86_400_000;
const gone=file=>!fs.lstatSync(file,{throwIfNoEntry:false});
function trashDir(root){const dir=path.join(root,'.mizan-trash');try{const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('trash_directory_unsafe');}catch(e){if(e.code!=='ENOENT')throw e;}return dir;}
// A crash can leave half a line. It must not make the other entries unreachable.
function readTrashRows(root){const dir=trashDir(root),file=path.join(dir,'index.jsonl');try{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('trash_index_unsafe');const rows=fs.readFileSync(file,'utf8').split('\n').flatMap(line=>{try{const row=JSON.parse(line);return typeof row?.id==='string'&&/^[a-f0-9]{32}$/.test(row.id)&&typeof row.original==='string'?[row]:[];}catch{return[];}});return{dir,file,rows};}catch(e){if(e.code==='ENOENT')return{dir,file,rows:[]};throw e;}}
function appendTrashRow(root,row){const {dir,file}=readTrashRows(root);fs.mkdirSync(dir,{recursive:true,mode:0o700});const fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_APPEND|fs.constants.O_CREAT|(fs.constants.O_NOFOLLOW??0),0o600);try{const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1)throw new Error('trash_index_unsafe');const last=Buffer.alloc(1);if(st.size)fs.readSync(fd,last,0,1,st.size-1);fs.writeSync(fd,`${st.size&&last[0]!==10?'\n':''}${JSON.stringify(row)}\n`);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function keepTrashRows(root,keep){const{file,rows}=readTrashRows(root),next=rows.filter(keep);atomicWrite(file,Buffer.from(next.map(x=>`${JSON.stringify(x)}\n`).join('')),{overwrite:fs.existsSync(file)});}
/** Bytes below a path, up to 10,000 entries. */
function weigh(file){
 let bytes=0,visited=0,partial=false;const scan=(p,depth)=>{if(visited>=10_000||depth>32){partial=true;return;}let st;try{st=fs.lstatSync(p);}catch{return;}visited++;if(st.isFile())bytes+=st.size;else if(st.isDirectory()){let names=[];try{names=fs.readdirSync(p);}catch{}for(const name of names)scan(path.join(p,name),depth+1);}};
 scan(file,0);return{bytes,partial};
}

export const trashTools={
 /** AI-written (Claude): a path that may be read or copied, also inside an entry of the trash. The rules of the original path still apply. */
 _readable(input){
  const r=resolveSafe(this.policy,input,{trash:true}),parts=r.relative.split('/');
  if(!parts.some(x=>x.toLowerCase()==='.mizan-trash'))return r;
  const[top,id,...rest]=parts,row=top==='.mizan-trash'&&/^[a-f0-9]{32}$/.test(id??'')&&readTrashRows(r.root).rows.find(x=>x.id===id);if(!row)throw new Error('protected_path');
  const stack=[[r.absolute,[row.original,...rest].join('/')]];let seen=0;
  while(stack.length){
   const[file,original]=stack.pop();if(hidden(this.policy,original))throw new Error('denied_read_path');
   if(!fs.lstatSync(file).isDirectory())continue;
   for(const name of fs.readdirSync(file)){if(++seen>this.policy.fs.maxEntries)throw new Error('subtree_too_large_to_verify');stack.push([path.join(file,name),`${original}/${name}`]);}
  }
  return r;
 },
 /** Moves a checked file or folder to the trash of its root. */
 _toTrash(r,{id=crypto.randomBytes(16).toString('hex'),note,original=r.relative}={}){
  assertMovable(this.policy,r);const dir=trashDir(r.root);fs.mkdirSync(dir,{recursive:true,mode:0o700});const target=path.join(dir,id);relocate(r.root,r.absolute,target);
  const row={id,original,at:new Date().toISOString(),type:fs.statSync(target).isDirectory()?'directory':'file',...(note?{note}:{})};
  try{appendTrashRow(r.root,row);}catch(e){try{fs.renameSync(target,r.absolute);}catch{}throw e;}return row;
 },
 _trashed(){return this.policy.roots.flatMap(root=>{const{dir,rows}=readTrashRows(root);return rows.filter(row=>fs.existsSync(path.join(dir,row.id))).map(row=>({...row,root}));});},
 /** Moves a trash entry back, or to another place. */
 _fromTrash(root,id,to){
  const{dir,rows}=readTrashRows(root),row=rows.find(x=>x.id===id),source=path.join(dir,id);if(!row||!fs.existsSync(source))throw new Error('trash_entry_not_found');
  const r=resolveSafe(this.policy,path.join(root,to??row.original),{write:true,allowMissing:true});if(r.root!==root)throw new Error('cross_root_move_refused');if(!gone(r.absolute))throw new Error('restore_destination_exists');
  assertDestination(this.policy,{root,absolute:source},r);
  const dirs=this._folders(root,path.dirname(r.absolute));relocate(root,source,r.absolute);keepTrashRows(root,x=>x.id!==id);return{row,r,dirs};
 },

 _mizan_trash({path:input,paths,pattern,older_than_days,if_hash,note,dry_run=false}){
  if(input!==undefined&&paths)throw new Error('choose_one_of: path, paths');let names=paths??(input===undefined?null:[input]);const old=older_than_days===undefined?null:Date.now()-older_than_days*DAY;if(!names&&pattern===undefined)throw new Error('path_required');
  if(pattern!==undefined){const matches=nameFilter([pattern]),bases=(names??['.']).map(name=>resolveSafe(this.policy,name,{allowRoot:true}));names=[...new Set(bases.flatMap(r=>{const scan=this._walk(r,false);if(scan.partial)throw new Error('too_many_files_to_search: give a path');return scan.items.filter(file=>!scan.folders.has(file)&&matches(relativeFor(r.absolute,file)));}))];if(names.length>200)throw new Error(`too_many_matches: ${names.length}, at most 200`);}
  let targets=names.map(name=>resolveSafe(this.policy,name,{write:true}));if(old!==null)targets=targets.filter(r=>fs.statSync(r.absolute).mtimeMs<old);
  if(if_hash){if(targets.length!==1)throw new Error('if_hash_needs_one_file');if(sha256(readRegular(targets[0].absolute,this.policy.fs.maxReadBytes,targets[0].root))!==if_hash)throw new Error('hash_mismatch');}
  for(const r of targets)assertMovable(this.policy,r);if(dry_run)return{dry_run:true,would_trash:targets.map(r=>r.relative)};
  const rows=this._step('mizan_trash',journal=>targets.map(r=>{const row=this._toTrash(r,{note:note&&cut(note,200)});journal({kind:'trash',root:r.root,id:row.id,path:r.absolute});return{trashed:row.original,id:row.id};}));
  return paths||pattern!==undefined||old!==null?{trashed:rows.map(x=>({path:x.trashed,id:x.id}))}:rows[0];
 },
 _mizan_trash_list({offset=0,query,type,since,sort='newest',sizes=false,peek}={}){
  let rows=this._trashed().reverse();
  if(peek!==undefined){
   const row=rows.find(x=>x.id===peek);if(!row||hidden(this.policy,row.original))throw new Error('trash_entry_not_found');const file=path.join(trashDir(row.root),row.id),facts={id:row.id,original:row.original,type:row.type};
   if(row.type==='directory')return{...facts,entries:fs.readdirSync(file,{withFileTypes:true}).filter(x=>!hidden(this.policy,`${row.original}/${x.name}`)).map(x=>x.isDirectory()?`${x.name}/`:x.name).sort().slice(0,200)};
   const bytes=readRegular(file,this.policy.fs.maxReadBytes,row.root);return{...facts,bytes:bytes.length,...(isText(bytes)?{text:cut(bytes.toString('utf8'),2000)}:{binary:true})};
  }
  if(query)rows=rows.filter(x=>`${x.original}\n${x.note??''}`.toLowerCase().includes(query.toLowerCase()));if(type)rows=rows.filter(x=>x.type===(type==='folder'?'directory':'file'));if(since)rows=rows.filter(x=>Date.parse(x.at)>=timeOf(since));
  if(sizes||sort==='size')rows=rows.map(x=>({...x,bytes:weigh(path.join(trashDir(x.root),x.id)).bytes}));if(sort==='size')rows.sort((a,b)=>b.bytes-a.bytes);if(sort==='name')rows.sort((a,b)=>a.original<b.original?-1:1);
  const{shown,rest}=page(rows,{offset});return{entries:shown,...rest};
 },
 _mizan_restore({id,ids,path:input,latest,to,overwrite=false,dry_run=false}){
  if(!onlyOne({id,ids,path:input,latest},'id','ids','path','latest'))throw new Error('id_required: or ids, path, latest');const all=this._trashed().reverse();let rows;
  if(latest)rows=all.slice(0,1);else if(input!==undefined){const r=resolveSafe(this.policy,input,{write:true,allowMissing:true});rows=all.filter(x=>x.root===r.root&&x.original===r.relative).slice(0,1);}
  else rows=(ids??[id]).map(one=>{if(!/^[a-f0-9]{32}$/.test(one))throw new Error('invalid_trash_id');return all.find(x=>x.id===one);});
  if(!rows.length||rows.some(x=>!x))throw new Error('trash_entry_not_found');if(to!==undefined&&rows.length>1)throw new Error('to_needs_one_entry');
  const plan=rows.map(row=>{const target=resolveSafe(this.policy,to===undefined?path.join(row.root,row.original):to,{write:true,allowMissing:true}),taken=!gone(target.absolute);if(taken&&!overwrite)throw new Error('restore_destination_exists');return{row,target,taken};});
  const done=plan.map(({row,target,taken})=>({restored:target.relative,id:row.id,...(taken?{replaced:true}:{})}));if(dry_run)return{dry_run:true,would_restore:done};
  this._step('mizan_restore',note=>{for(const{row,target,taken}of plan){
   if(taken)note({kind:'trash',root:target.root,id:this._toTrash(target).id,path:target.absolute});
   const{dirs}=this._fromTrash(row.root,row.id,target.relative);if(dirs.length)note({kind:'mkdir',dirs});note({kind:'restore',root:row.root,id:row.id,path:target.absolute,...(to===undefined?{}:{original:row.original})});
  }});
  return ids?{restored:done.map(({restored:place,...row})=>({path:place,...row}))}:done[0];
 },
 _mizan_empty_trash({root:requested,confirm=false,all_roots=false,ids,query,older_than_days,keep_last,list=false}){
  if(all_roots){if(requested)throw new Error('choose_one_of: root, all_roots');const roots=this.policy.roots.map(root=>this._mizan_empty_trash({root,confirm,ids,query,older_than_days,keep_last,list}));return{roots};}
  const root=requested?this.policy.roots.find(x=>path.resolve(x)===path.resolve(requested)):this.policy.roots[0];if(!root)throw new Error('root_must_match_configured_root');
  const{dir,file,rows}=readTrashRows(root),filtered=ids||query||older_than_days!==undefined||keep_last!==undefined;let names;
  if(filtered){
   let some=rows.toReversed();if(keep_last)some=some.slice(keep_last);if(ids)some=some.filter(x=>ids.includes(x.id));if(query)some=some.filter(x=>x.original.toLowerCase().includes(query.toLowerCase()));if(older_than_days!==undefined)some=some.filter(x=>Date.parse(x.at)<Date.now()-older_than_days*DAY);names=some.map(x=>x.id).filter(id=>fs.existsSync(path.join(dir,id)));
  }else try{names=fs.readdirSync(dir).filter(name=>name!=='index.jsonl');}catch(e){if(e.code==='ENOENT')return{root,empty:true,preview:true,items:0,bytes:0};throw e;}
  let bytes=0,partial=false;for(const name of names){const x=weigh(path.join(dir,name));bytes+=x.bytes;partial||=x.partial;}
  const facts={items:names.length,bytes,partial,...(list?{entries:rows.filter(x=>names.includes(x.id)).slice(-200).map(({id,original,at})=>({id,original,at}))}:{})};
  if(confirm!==true)return{root,preview:true,...facts,warning:'permanent_deletion_requires_confirm_true'};
  for(const name of names)fs.rmSync(path.join(dir,name),{recursive:true,force:false});
  if(filtered)keepTrashRows(root,x=>!names.includes(x.id));else try{fs.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}
  return{root,preview:false,emptied:true,...facts};
 },

 // AI-assisted change (Claude): the undo journal survives restarts, scoped to owner and root. One call is one step in it.
 _undoFile(){return path.join(stateDirectory(),'undo',`${sha256(Buffer.from(`${this.owner}\0${this.policy.roots[0]}`)).slice(0,32)}.json`);},
 /** Several conversations of one account share the journal, each through an engine of its own. */
 _syncUndo(){
  const file=this._undoFile();if(this.undoFor!==file){this.undoFor=file;this.undoStamp=null;this.undo=[];this.redo=[];}
  const seen=this.policy.fs.persistUndo?this._undoStamp(file):null;if(!seen||seen===this.undoStamp)return;
  try{
   const saved=JSON.parse(readRegular(file,48*1024*1024).toString('utf8')),bytes=x=>x.old===undefined||x.old===null?x:{...x,old:Buffer.from(x.old,'base64')};
   // Up to 0.10 the file was a list of single changes.
   const read=rows=>rows.map(x=>x.changes?{...x,changes:x.changes.map(bytes)}:{changes:[bytes(x)]});this.undo=read(Array.isArray(saved)?saved:saved.undo);this.redo=read(saved.redo??[]);this.undoStamp=seen;
  }catch{}
 },
 _undoStamp(file){const st=fs.statSync(file,{throwIfNoEntry:false});return st?`${st.ino}:${st.size}:${st.mtimeMs}`:null;},
 _saveUndo(){
  for(const steps of [this.undo,this.redo]){const size=step=>step.changes.reduce((n,x)=>n+(x.old?.length??0),0);let bytes=steps.reduce((n,step)=>n+size(step),0);while(steps.length>MAX_STEPS||bytes>MAX_JOURNAL_BYTES)bytes-=size(steps.shift());}
  if(!this.policy.fs.persistUndo)return;
  try{const file=this._undoFile(),plain=steps=>steps.map(step=>({...step,changes:step.changes.map(x=>x.old?{...x,old:x.old.toString('base64')}:x)}));fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});atomicWrite(file,Buffer.from(JSON.stringify({undo:plain(this.undo),redo:plain(this.redo)})),{overwrite:fs.existsSync(file)});this.undoStamp=this._undoStamp(file);}catch{}
 },
 /** Runs `work` as one step: `note` takes every change it made. If it fails halfway, these are taken back. */
 _step(tool,work){
  this._syncUndo();const changes=[];
  try{const result=work(change=>changes.push(change));if(changes.length){this.undo.push({at:new Date().toISOString(),tool,changes});this.redo=[];this._saveUndo();}return result;}
  catch(e){const kept=[];for(const change of changes.reverse())try{this._revert(change);}catch{kept.push(change.path?this._shown(change.path):change.kind);}if(kept.length)throw new Error(`${e.message}: these files keep the new text: ${kept.join(', ')}`);throw e;}
 },
 _shown(file){const root=this.policy.roots.find(r=>!relativeFor(r,file).startsWith('..'));return root?relativeFor(root,file):path.basename(file);},
 /** Takes back one change. Returns what happened, and as `inverse` the change that brings it back. */
 _revert(change){
  // Entries of older versions have no kind.
  const kind=change.kind??(change.moveFrom?'move':'write'),file=change.path??null,facts={kind:kind==='delete'?'write':kind,...(file?{path:this._shown(file)}:{})},root=change.root??(file?this.policy.roots.find(r=>!relativeFor(r,file).startsWith('..')):null);
  for(const one of [kind==='trash'?null:file,change.moveFrom,...(change.dirs??[])])if(one)resolveSafe(this.policy,one,{write:true,allowMissing:true});
  if(kind==='trash'){
   let back;try{back=this._fromTrash(root,change.id,change.to);}catch(e){if(e.message!=='trash_entry_not_found')throw e;return{undone:false,reason:'trash_was_emptied',...facts};}
   return{undone:true,...facts,path:back.r.relative,inverse:{kind:'restore',root,id:change.id,path:back.r.absolute,original:back.row.original}};
  }
  if(kind==='restore'||kind==='copy'){if(gone(file))return{undone:false,reason:'file_no_longer_exists',...facts};const r=resolveSafe(this.policy,file,{write:true}),row=this._toTrash(r,change);return{undone:true,...facts,inverse:{kind:'trash',root:r.root,id:row.id,path:file,...(change.original?{to:r.relative}:{})}};}
  if(kind==='mkdir'){const left=change.dirs.filter(dir=>!gone(dir)).reverse(),taken=[];for(const dir of left)try{pinned(root??this.policy.roots.find(r=>!relativeFor(r,dir).startsWith('..')),dir,one=>fs.rmdirSync(one));taken.unshift(dir);}catch(e){if(e.code!=='ENOTEMPTY')throw e;break;}return{undone:taken.length>0||!left.length,...(taken.length<left.length?{reason:'folder_is_not_empty'}:{}),kind,path:this._shown(change.dirs[0]),...(taken.length?{inverse:{kind:'rmdir',dirs:taken}}:{})};}
  if(kind==='rmdir'){for(const dir of change.dirs)fs.mkdirSync(dir,{recursive:true,mode:0o700});return{undone:true,kind:'mkdir',path:this._shown(change.dirs[0]),inverse:{kind:'mkdir',dirs:change.dirs}};}
  // A command can delete a file behind the journal's back. Such an entry must not block the older ones.
  if(kind==='move'){
   if(gone(file))return{undone:false,reason:'moved_file_no_longer_exists',...facts};assertMovable(this.policy,resolveSafe(this.policy,file,{write:true}));if(!gone(change.moveFrom))throw new Error('undo_destination_exists');
   relocate(root,file,change.moveFrom,fs.statSync(file).isFile());return{undone:true,...facts,inverse:{kind:'move',path:change.moveFrom,moveFrom:file}};
  }
  if(kind==='delete'){if(!gone(file))throw new Error('undo_refused_file_changed: a file with this name exists again');atomicWrite(file,change.old,{overwrite:false,root,mode:change.mode});return{undone:true,...facts,inverse:{kind:'write',path:file,old:null,created:true,afterHash:sha256(change.old)}};}
  if(gone(file)){
   if(change.created)return{undone:true,note:'the new file was already gone',...facts};if(gone(path.dirname(file)))return{undone:false,reason:'folder_no_longer_exists',...facts};
   atomicWrite(file,change.old,{overwrite:false,root});return{undone:true,note:'the deleted file is back in its earlier version',...facts};
  }
  const now=readRegular(file,Infinity,root);if(sha256(now)!==change.afterHash)throw new Error('undo_refused_file_changed: use skip:true to pass over this change');
  if(change.created){const mode=fs.statSync(file).mode&0o777;pinned(root,file,one=>fs.unlinkSync(one));return{undone:true,...facts,inverse:{kind:'delete',path:file,old:now,mode}};}
  atomicWrite(file,change.old,{overwrite:true,root});return{undone:true,...facts,inverse:{kind:'write',path:file,old:now,created:false,afterHash:sha256(change.old)}};
 },
 _mizan_undo({skip=false,steps=1,path:input,since,redo=false,list=false,dry_run=false}={}){
  this._syncUndo();const from=redo?this.redo:this.undo,to=redo?this.undo:this.redo;
  const describe=step=>({...(step.at?{at:step.at.slice(0,19)+'Z',tool:step.tool}:{}),changes:step.changes.filter(x=>x.kind!=='mkdir'||step.changes.length===1).slice(0,20).map(x=>`${x.kind??(x.moveFrom?'move':'write')} ${x.path?this._shown(x.path):x.dirs?this._shown(x.dirs[0]):x.id}`)});
  if(list){const{shown,rest}=page(from.toReversed().map(describe));return{steps:shown,...rest,...(redo?{}:{can_redo:this.redo.length})};}
  let chosen=from.slice(-steps);
  if(input!==undefined){const r=resolveSafe(this.policy,input,{allowMissing:true}),step=from.findLast(x=>x.changes.some(c=>[c.path,c.moveFrom].includes(r.absolute)));if(!step)return{undone:false,reason:'no_change_of_this_path_in_the_journal'};chosen=[step];}
  else if(since!==undefined){const at=timeOf(since);chosen=from.filter(x=>x.at&&Date.parse(x.at)>=at);}
  chosen=chosen.toReversed();if(!chosen.length)return{undone:false,reason:'empty_journal',...(redo?{redo:true}:{})};
  if(dry_run)return{dry_run:true,[redo?'would_redo':'would_undo']:chosen.map(describe)};
  const rows=[],drop=step=>{from.splice(from.indexOf(step),1);};
  try{for(const step of chosen){
   if(skip){const last=step.changes.at(-1);drop(step);rows.push({undone:false,reason:'skipped',kind:last.kind??(last.moveFrom?'move':'write'),...(last.path&&last.kind!=='trash'?{path:this._shown(last.path)}:{})});continue;}
   const inverse=[];
   try{while(step.changes.length){const{inverse:back,...row}=this._revert(step.changes.at(-1));step.changes.pop();if(back)inverse.push(back);rows.push(row);}}
   finally{if(inverse.length)to.push({at:new Date().toISOString(),tool:step.tool??'mizan_undo',changes:inverse});}
   drop(step);
  }}catch(e){if(rows.length)e.message+=` (${rows.filter(x=>x.undone).length} earlier changes were already taken back)`;throw e;}
  finally{this._saveUndo();}
  // Folders that came along with a file need no line of their own.
  const told=rows.filter(x=>x.kind!=='mkdir'||rows.length===1);const seen=told.length?told:rows;
  return{...(seen.length===1?seen[0]:{undone:seen.some(x=>x.undone),changes:page(seen).shown}),...(redo?{redone:true}:{}),remaining:from.length};
 },
};
