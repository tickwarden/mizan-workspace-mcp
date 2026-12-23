import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {DEPENDENCIES} from './backup.js';
import {atomicWrite,sha256,isSensitivePath,stateDirectory,within} from './paths.js';

const ownerHash=owner=>sha256(Buffer.from(String(owner).toLowerCase()));
const hidden=rel=>rel.split(/[\\/]+/).some(x=>x==='.mizan'||x==='.mizan-trash'||isSensitivePath(x));

export class WorkspaceStore{
 constructor(root=stateDirectory()){this.root=path.resolve(root);fs.mkdirSync(this.root,{recursive:true,mode:0o700});const st=fs.lstatSync(this.root);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('workspace_state_directory_unsafe');fs.chmodSync(this.root,0o700);this.base=path.join(this.root,'workspaces');this.index=path.join(this.root,'workspace-index');this.envs=path.join(this.root,'workspace-envs');for(const dir of [this.base,this.index,this.envs]){fs.mkdirSync(dir,{recursive:true,mode:0o700});const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink())throw new Error('workspace_store_directory_unsafe');fs.chmodSync(dir,0o700);}}
 _id(identity){return sha256(Buffer.from(String(identity))).slice(0,32);}
 _basePath(id){if(!/^[a-f0-9]{32}$/.test(id))throw new Error('invalid_workspace_id');return path.join(this.base,id);}
 _indexPath(id){return path.join(this.index,`${id}.json`);}
 // New environments live beside the base workspace. Older ones were nested in it (base/envs/<id>), which made
 // carry_files copy the target into itself; those rows have no `external` flag and keep their original path.
 _envPath(row,env=row.current){const base=this._basePath(row.id);if(env==='base')return base;if(!/^[a-f0-9]{16}$/.test(env))throw new Error('workspace_environment_invalid');const external=row.environments.find(x=>x.id===env)?.external===true;if(external)return path.join(this.envs,row.id,env);const target=path.join(base,'envs',env);if(!within(base,target))throw new Error('workspace_environment_invalid');return target;}
 _load(id){const file=this._indexPath(id);let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size>64*1024)throw new Error('workspace_index_unsafe');const row=JSON.parse(fs.readFileSync(fd,'utf8'));if(row?.version!==1||row.id!==id||typeof row.ownerHash!=='string'||!/^[a-f0-9]{64}$/.test(row.ownerHash)||!Array.isArray(row.environments)||!row.environments.some(x=>x.id===row.current))throw new Error('workspace_index_invalid');for(const env of row.environments)if(!env||typeof env.id!=='string'||(env.id!=='base'&&!/^[a-f0-9]{16}$/.test(env.id))||typeof env.label!=='string')throw new Error('workspace_index_invalid');return row;}catch(e){if(e.code==='ENOENT')return null;throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}}
 _save(row){atomicWrite(this._indexPath(row.id),Buffer.from(JSON.stringify(row,null,2)+'\n'),{overwrite:fs.existsSync(this._indexPath(row.id))});}
 _ensureRoot(row,env=row.current){const target=this._envPath(row,env);fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});fs.mkdirSync(target,{recursive:true,mode:0o700});const st=fs.lstatSync(target);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('workspace_root_unsafe');fs.chmodSync(target,0o700);return target;}
 open(identity,owner){const id=this._id(identity),who=ownerHash(owner),base=this._basePath(id);fs.mkdirSync(base,{recursive:true,mode:0o700});const bst=fs.lstatSync(base);if(!bst.isDirectory()||bst.isSymbolicLink())throw new Error('workspace_root_unsafe');fs.chmodSync(base,0o700);let row=this._load(id);const now=new Date().toISOString();if(!row)row={version:1,id,ownerHash:who,current:'base',createdAt:now,lastUsedAt:now,environments:[{id:'base',label:'initial',createdAt:now}]};if(row.ownerHash!==who)throw new Error('workspace_owner_mismatch');const current=this._ensureRoot(row);row.lastUsedAt=now;this._save(row);return{id,ownerHash:who,root:current,record:row};}
 _stats(root,skip=new Set(),all=false){let files=0,bytes=0,visited=0,partial=false;const stack=[root];while(stack.length){const dir=stack.pop();let st;try{st=fs.lstatSync(dir);}catch{continue;}if(!st.isDirectory()||st.isSymbolicLink())continue;let names=[];try{names=fs.readdirSync(dir);}catch{continue;}for(const name of names){if(++visited>10_000){partial=true;break;}const file=path.join(dir,name),rel=path.relative(root,file);if(!all&&hidden(rel)||skip.has(file))continue;let item;try{item=fs.lstatSync(file);}catch{continue;}if(item.isSymbolicLink())continue;if(item.isDirectory())stack.push(file);else if(item.isFile()&&item.nlink===1){files++;bytes+=item.size;}}if(partial)break;}return{files,bytes,partial};}
 list(owner,currentId,{stats=true,offset=0,limit=Infinity}={}){const who=ownerHash(owner),rows=[];let names=[];try{names=fs.readdirSync(this.index).filter(x=>/^[a-f0-9]{32}\.json$/.test(x)).slice(0,1000);}catch{}for(const name of names){const id=name.slice(0,32);let row;try{row=this._load(id);}catch{continue;}if(!row||row.ownerHash!==who)continue;let root;try{root=this._envPath(row);const st=fs.lstatSync(root);if(!st.isDirectory()||st.isSymbolicLink())continue;}catch{continue;}rows.push({workspace_id:id,current:id===currentId,label:row.environments.find(x=>x.id===row.current)?.label||'workspace',last_used_at:row.lastUsedAt,...(stats?{stats:()=>this._stats(root,this._nested(row))}:{})});}return rows.sort((a,b)=>b.last_used_at.localeCompare(a.last_used_at)).slice(offset,offset+limit).map(({stats,...row})=>({...row,...stats?.()}));}
 count(owner){return this.list(owner,null,{stats:false}).length;}
 rotate(identity,owner,{label='fresh',carryFiles=false}={}){const opened=this.open(identity,owner),row=opened.record;if(row.environments.length>=64)throw new Error('workspace_environment_limit: delete one with mizan_workspace action:delete');if(typeof label!=='string'||!/^[a-z0-9][a-z0-9-]{0,23}$/.test(label))throw new Error('invalid_environment_label');const previous=row.current,previousRoot=opened.root,env=crypto.randomBytes(8).toString('hex'),now=new Date().toISOString();row.environments.push({id:env,label,createdAt:now,external:true});const next=this._ensureRoot(row,env);let copied={files:0,bytes:0,skipped:0,partial:false};if(carryFiles)copied=this._copy(previousRoot,next,this._nested(row),{complete:true});row.current=env;row.lastUsedAt=now;this._save(row);return{id:row.id,root:next,environment:env,previous_environment:previous,label,carried_files:carryFiles,...copied};}
 // Legacy environments nested in the base directory are separate workspaces, not content of the base one.
 _nested(row){return new Set(row.environments.filter(x=>x.id!=='base'&&x.external!==true).map(x=>path.join(this._basePath(row.id),'envs',x.id)));}
 environments(identity,owner){const{record}=this.open(identity,owner);return record.environments.map(({id,label,createdAt})=>{let stats={files:0,bytes:0,partial:false};try{stats=this._stats(this._envPath(record,id),this._nested(record));}catch{}return{environment:id,label,created_at:createdAt,current:id===record.current,...stats};});}
 switchTo(identity,owner,env){const{record}=this.open(identity,owner),target=record.environments.find(x=>x.id===env);if(!target)throw new Error('workspace_environment_not_found');const root=this._ensureRoot(record,env);record.current=env;record.lastUsedAt=new Date().toISOString();this._save(record);return{id:record.id,root,environment:env,label:target.label};}
 adopt(identity,owner,sourceId){const target=this.open(identity,owner);if(sourceId===target.id)throw new Error('cannot_adopt_current_workspace');const source=this._load(sourceId);if(!source||source.ownerHash!==target.ownerHash)throw new Error('workspace_not_found_or_not_owned');const sourceRoot=this._envPath(source),st=fs.lstatSync(sourceRoot);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('workspace_source_unsafe');return{source_workspace_id:sourceId,target_workspace_id:target.id,...this._copy(sourceRoot,target.root,this._nested(source))};}
 /** Never overwrites. `complete` keeps hidden files such as .git and .env: the copy stays in the same workspace. */
 _copy(source,target,skip=new Set(),{complete=false}={}){
  const MAX_FILES=5000,MAX_BYTES=64*1024*1024,read=fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0),create=fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW??0);
  let files=0,bytes=0,skipped=0,partial=false,visited=0;const queue=[''],dependencies=[];
  // Level by level, so that the project's own files come before whatever is deep inside it.
  for(let at=0;at<queue.length&&!partial;at++){
   const folder=queue[at];let entries;try{const st=fs.lstatSync(path.join(source,folder));if(!st.isDirectory())throw new Error('not_a_directory');entries=fs.readdirSync(path.join(source,folder),{withFileTypes:true});}catch{skipped++;continue;}
   for(const entry of entries){
    const rel=folder?`${folder}/${entry.name}`:entry.name,src=path.join(source,rel),dst=path.join(target,rel);
    if(skip.has(src)||complete&&rel==='.mizan-trash')continue;
    if(++visited>MAX_FILES){partial=true;break;}
    if(!complete&&hidden(rel)||!entry.isDirectory()&&!entry.isFile()){skipped++;continue;}
    if(entry.isDirectory()){
     if(DEPENDENCIES.has(entry.name)){skipped++;dependencies.push(rel);continue;}
     try{fs.mkdirSync(dst,{mode:0o700});}catch(e){if(e.code!=='EEXIST'||!fs.lstatSync(dst).isDirectory()){skipped++;continue;}}
     queue.push(rel);continue;
    }
    let from,to,created=false;
    try{
     from=fs.openSync(src,read);const st=fs.fstatSync(from);if(!st.isFile()||st.nlink!==1)throw new Error('source_changed');
     if(st.size>MAX_BYTES-bytes){skipped++;partial=true;break;}
     const data=fs.readFileSync(from);to=fs.openSync(dst,create,0o600);created=true;fs.writeFileSync(to,data);fs.fchmodSync(to,st.mode&0o777);files++;bytes+=data.length;
    }catch(e){skipped++;if(e.code!=='EEXIST')partial=true;if(created)try{fs.unlinkSync(dst);}catch{}}
    finally{if(from!==undefined)fs.closeSync(from);if(to!==undefined)fs.closeSync(to);}
   }
  }
  return{files,bytes,skipped,partial,...(dependencies.length?{skipped_dependencies:dependencies.slice(0,20)}:{})};
 }
 /** Permanently deletes one environment that is not in use. Without `confirm` it only counts what would go. */
 deleteEnvironment(identity,owner,env,confirm=false){
  const{record}=this.open(identity,owner),target=record.environments.find(x=>x.id===env);if(!target)throw new Error('workspace_environment_not_found');
  if(env==='base')throw new Error('base_environment_cannot_be_deleted');if(env===record.current)throw new Error('current_environment_cannot_be_deleted: switch to another one first');
  const root=this._envPath(record,env),stats=this._stats(root,new Set(),true);
  if(!confirm)return{environment:env,label:target.label,...stats,deleted:false,warning:'permanent_deletion_requires_confirm_true'};
  // Out of the list first: if deleting fails halfway, nobody can switch to the rest.
  record.environments=record.environments.filter(x=>x.id!==env);this._save(record);fs.rmSync(root,{recursive:true,force:true});
  return{environment:env,label:target.label,...stats,deleted:true};
 }
}
