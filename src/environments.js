// Workspaces, environments and backups of an account. They become methods of ToolEngine.
import {resetScratchTmp} from './sandbox.js';
import {stateDirectory} from './paths.js';
import fs from 'node:fs';
import path from 'node:path';
import {atomicWrite,relativeFor,resolveSafe} from './paths.js';
import {page,slice} from './excerpt.js';
import {onlyOne} from './util.js';

const MAX_NEW_FILES=50;
/** Tells whether two files hold the same bytes, without loading them. */
function sameContent(a,b){
 const flags=fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0);let one,two;
 try{
  one=fs.openSync(a,flags);two=fs.openSync(b,flags);const left=Buffer.alloc(65_536),right=Buffer.alloc(65_536);
  for(let at=0;;){const n=fs.readSync(one,left,0,left.length,at),m=fs.readSync(two,right,0,right.length,at);if(n!==m||!left.subarray(0,n).equals(right.subarray(0,m)))return false;if(!n)return true;at+=n;}
 }catch{return false;}finally{for(const fd of [one,two])if(fd!==undefined)fs.closeSync(fd);}
}

export const environmentTools={
 _clearInteractiveState({keepVars=false,keepJobs=false}={}){
  if(!keepJobs)this.dispose();const variables=keepVars?0:this.vars.size;if(!keepVars)this.vars.clear();
  const requests=this.inputs.list(this.inputOwner);for(const row of requests)this.inputs.clear(this.inputOwner,row.request_id);
  return{variables_cleared:variables,inputs_cleared:requests.length};
 },
 _rotateEnvironment({label='fresh',carryFiles=false,carry,exclude,keepVars=false}={}){
  if(!this.workspaceStore)throw new Error('workspace_store_unavailable');
  const rotated=this.workspaceStore.rotate(this.workspaceIdentity,this.owner,{label,carryFiles,carry,exclude,policy:this.policy});this.policy={...this.policy,roots:[rotated.root]};const cleared=this._clearInteractiveState({keepVars});
  this.audit?.write({type:'workspace_environment_rotated',workspace_id:rotated.id,environment:rotated.label,carried_files:carryFiles});return{...rotated,...cleared};
 },
 /** The files of a folder, by their path in it. */
 _filesOf(root){const scan=this._walk({root,absolute:root},false);return{files:new Map(scan.items.filter(x=>!scan.folders.has(x)).map(x=>[relativeFor(root,x),x])),partial:scan.partial};},
 _mizan_workspace({action='list',workspace_id,environment,label,pattern,dry_run=false,confirm=false,offset=0}){
  const store=this.workspaceStore,who=[this.workspaceIdentity,this.owner];if(!store)throw new Error('workspace_store_unavailable');
  const change=()=>{if(!this.policy.fs.allowWrite)throw new Error('write_disabled');};
  if(action==='list'){const workspaces=store.list(this.owner,this.workspaceId,{offset,limit:20}),total=store.count(this.owner),next=offset+workspaces.length;return{workspaces,...(next<total?{total,next_offset:next}:{})};}
  if(action==='current'){const current=store.open(...who);return{workspace_id:current.id,root:current.root,current:true,environment:current.record.current,label:current.record.environments.find(x=>x.id===current.record.current)?.label||'workspace'};}
  if(action==='environments'){const{shown,rest}=page(store.environments(...who),{offset});return{environments:shown,...rest};}
  if(action==='adopt'){change();if(!workspace_id)throw new Error('workspace_id_required');return store.adopt(...who,workspace_id,{pattern,dryRun:dry_run,policy:this.policy});}
  if(action==='rename'){change();if(!label)throw new Error('label_required');return store.rename(...who,environment,label);}
  if(action==='switch'){
   change();if(!environment)throw new Error('environment_required');const next=store.switchTo(...who,environment);this.policy={...this.policy,roots:[next.root]};const cleared=this._clearInteractiveState();
   this.audit?.write({type:'workspace_environment_switched',workspace_id:next.id,environment:next.label});return{...next,...cleared};
  }
  if(action==='delete'){change();if(!environment)throw new Error('environment_required');const result=store.deleteEnvironment(...who,environment,confirm&&!dry_run);if(result.deleted)this.audit?.write({type:'workspace_environment_deleted',environment:result.label});return result;}
  const other=workspace_id||environment?store.rootOf(...who,{workspaceId:workspace_id,environment}):null;
  if(action==='compare'){
   if(!other)throw new Error('workspace_id_or_environment_required');const here=this._filesOf(this.policy.roots[0]),there=this._filesOf(other),rows=[];let same=0;
   for(const[name,file]of here.files){const match=there.files.get(name);if(!match){rows.push({path:name,only:'here'});continue;}const a=fs.lstatSync(file,{throwIfNoEntry:false}),b=fs.lstatSync(match,{throwIfNoEntry:false});if(a&&b&&a.size===b.size&&sameContent(file,match))same++;else rows.push({path:name,here:a?.size??0,there:b?.size??0});}
   for(const name of there.files.keys())if(!here.files.has(name))rows.push({path:name,only:'there'});
   rows.sort((a,b)=>a.path<b.path?-1:1);const{shown,rest}=page(rows,{offset});return{same,differences:shown,...rest,...(here.partial||there.partial?{partial:true}:{})};
  }
  const root=other??this.policy.roots[0],{files,partial}=this._filesOf(root),matching=[...files].map(([name,file])=>({name,file,folder:false}));
  if(action==='recent')return{...this._rows(matching,{offset,details:true,sort:'newest',key:'files'}),...(partial?{partial:true}:{})};
  if(action==='stats'){
   const types=new Map();let bytes=0;const rows=matching.map(({name,file})=>{const size=fs.lstatSync(file,{throwIfNoEntry:false})?.size??0,type=path.extname(name).toLowerCase()||'(none)',row=types.get(type)??{type,files:0,bytes:0};row.files++;row.bytes+=size;types.set(type,row);bytes+=size;return{path:name,bytes:size};});
   return{files:rows.length,bytes,types:[...types.values()].sort((a,b)=>b.bytes-a.bytes).slice(0,15),largest:rows.sort((a,b)=>b.bytes-a.bytes).slice(0,10),...(partial?{partial:true}:{})};
  }
  throw new Error('invalid_workspace_action');
 },
 async _mizan_workspace_backup({action='create',backup_id,root,include_dependencies=false,exclude,note,pinned=true,path:input,offset=0}){
  const{roots}=this.policy;if(action==='list')return{backups:this.backups.list(roots)};
  if(action!=='create'&&!backup_id)throw new Error('backup_id_required');
  if(action==='verify')return this.backups.verify(roots,backup_id);
  // AI-assisted fix (Claude): delete and pin change what can be recovered, so a read-only policy refuses them.
  if((action==='delete'||action==='pin')&&!this.policy.fs.allowWrite)throw new Error('write_disabled');
  if(action==='delete')return this.backups.delete(roots,backup_id);
  if(action==='pin')return this.backups.pin(roots,backup_id,pinned);
  if(action==='files'){const{files,...rest}=this.backups.files(this.policy,backup_id,{pattern:input}),part=page(files,{offset});return{backup_id,...rest,files:part.shown,...part.rest};}
  if(action==='read'){
   if(!input)throw new Error('path_required');const file=this.backups.read(this.policy,backup_id,input),facts={backup_id,path:file.path,bytes:file.bytes.length,sha256:file.sha256};if(!file.text)return{...facts,binary:true};
   const max=this.policy.tools.maxResultChars,{part,...rest}=slice(file.bytes.toString('utf8'),offset,max,max);return{...facts,...(rest.next_index?{next_offset:rest.next_index,total_chars:rest.total_chars}:{}),text:part};
  }
  if(action==='diff'){
   const{changed,deleted,added,...facts}=await this.backups.diff(this.policy,backup_id,{restoreRoot:this._ownRoot()}),{shown,rest}=page([...changed.map(x=>({changed:x})),...deleted.map(x=>({deleted:x})),...added.map(x=>({added:x}))],{offset});
   return{...facts,changed:changed.length,deleted:deleted.length,added:added.length,files:shown,...rest};
  }
  const selected=root?roots.find(candidate=>path.resolve(candidate)===path.resolve(root)):roots[0];if(!selected)throw new Error('root_must_match_configured_root');
  return this.backups.create(this.policy,selected,{includeDependencies:include_dependencies,exclude,note});
 },
 /** AI-assisted fix (Claude): an account's workspace changes its folder with each environment, so its backups follow
  *  the current one. Configured roots (null here) still have to match the backup. */
 _ownRoot(){return this.workspaceStore?this.policy.roots[0]:null;},
 async _mizan_workspace_restore({backup_id,confirm=false,only_missing=false,paths,exclude,to,keep_newer=false,trash_extra=false,list=false}){
  if(to!==undefined&&trash_extra)throw new Error('choose_one_of: to, trash_extra');
  // The backup determines its root. Destination validation happens in the
  // backup layer, against that same root, rather than against roots[0].
  const result=await this.backups.restore(this.policy,backup_id,{confirm,onlyMissing:only_missing,paths,exclude,to,keepNewer:keep_newer,trashExtra:trash_extra,list,restoreRoot:this._ownRoot()});
  if(!trash_extra||!confirm)return result;
  // Files that the backup does not have go to the trash, as one step of the journal.
  const{extra,extra_paths:names,...rest}=result,left=[];
  const trashed=this._step('mizan_workspace_restore',journal=>names.flatMap(name=>{try{const r=resolveSafe(this.policy,path.join(rest.restore_root,name),{write:true}),row=this._toTrash(r);journal({kind:'trash',root:r.root,id:row.id,path:r.absolute});return[name];}catch{left.push(name);return[];}}));
  return{...rest,trashed:trashed.length,trashed_paths:trashed.slice(0,list?500:20),...(left.length?{not_trashed:left.slice(0,20)}:{})};
 },
 async _mizan_new_environment({label='fresh',carry_files=false,carry,exclude,from_backup,files,keep_vars=false,reset_temp=true,dry_run=false}){
  if(!this.workspaceStore)throw new Error('workspace_store_unavailable');const carryFiles=carry_files||Boolean(carry||exclude);if(from_backup&&carryFiles)throw new Error('choose_one_of: from_backup, carry_files');
  // Everything is checked before the switch, so that a mistake does not leave the account in a half-filled environment.
  const rows=Object.entries(files??{}),checked=[];if(rows.length||from_backup)this._require('mizan_write');if(rows.length>MAX_NEW_FILES)throw new Error(`too_many_files: at most ${MAX_NEW_FILES}`);
  for(const[name,text]of rows){
   if(typeof text!=='string')throw new Error('files_must_map_paths_to_text');if(path.isAbsolute(name))throw new Error('files_need_relative_paths');const data=Buffer.from(text);this._checkContent(data);
   const place=path.posix.normalize(name);if(place==='.'||checked.some(x=>x.place===place||x.place.startsWith(`${place}/`)||place.startsWith(`${x.place}/`)))throw new Error(`files_do_not_fit_together: ${name}`);resolveSafe(this.policy,place,{write:true,allowMissing:true});checked.push({place,data});
  }
  const backup=from_backup?await this.backups.verify(this.policy.roots,from_backup):null;
  if(dry_run)return{...this.workspaceStore.rotate(this.workspaceIdentity,this.owner,{label,carryFiles,carry,exclude,dryRun:true,policy:this.policy}),...(backup?{from_backup:{files:backup.files,bytes:backup.bytes}}:{}),...(rows.length?{new_files:checked.map(x=>x.place)}:{}),...(keep_vars?{}:{variables_to_clear:this._liveVars().size}),reset_temp};
  const result=this._rotateEnvironment({label,carryFiles,carry,exclude,keepVars:keep_vars});
  if(reset_temp)result.temp_reset=resetScratchTmp(stateDirectory(),this.owner);
  if(backup){const{restored,blocked}=await this.backups.restore(this.policy,from_backup,{confirm:true,restoreRoot:this.policy.roots[0]});result.from_backup={files:backup.files,bytes:backup.bytes,restored,blocked};}
  for(const{place,data}of checked){const r=resolveSafe(this.policy,place,{write:true,allowMissing:true});this._folders(r.root,path.dirname(r.absolute));atomicWrite(r.absolute,data,{overwrite:fs.existsSync(r.absolute),root:r.root});}
  return{...result,...(checked.length?{new_files:checked.length}:{})};
 },
};
