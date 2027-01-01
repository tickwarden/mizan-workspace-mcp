// What a session has besides files and programs: status, log, notes, schedules, forms, links and pages. They become methods of ToolEngine.
import {resetScratchTmp} from './sandbox.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {atomicWrite,resolveSafe,stateDirectory} from './paths.js';
import {isolationOf} from './sandbox.js';
import {verifyAudit,verifyAuditFile} from './audit.js';
import {fetchHtml,fetchPage} from './html.js';
import {imageSearch} from './image-search.js';
import {READ_ONLY,validateToolArguments} from './definitions.js';
import {page} from './excerpt.js';
import {cut,onlyOne,since as timeOf} from './util.js';
import {FORM_META,formResource} from './app-ui.js';

const VERSION=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url),'utf8')).version;
const DAY=86_400_000,HOUR=3_600_000,MAX_NOTES=500,MAX_NOTE_BYTES=4000;
const SNAPSHOT=/^[a-f0-9]{32}$/;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tagsOf=tags=>[...new Set(tags.map(x=>x.trim().toLowerCase()).filter(Boolean).map(x=>cut(x,40)))];

export const sessionTools={
 _mizan_status({show=[]}={}){
  const enabled=this.definitions(),{policy}=this,facts={profile:policy.profile,roots:policy.roots,owner:this.owner,session:this.session,writeEnabled:policy.fs.allowWrite,shellEnabled:policy.shell.enabled,shellIsolation:policy.shell.enabled?isolationOf(policy):null,networkEnabled:policy.network.enabled,toolCount:enabled.length,tools:enabled.map(t=>t.name),audit:this.audit?.checkpoint?.()??null};
  for(const part of show)facts[part]=this[`_status_${part}`]();return facts;
 },
 _status_limits(){
  const{fs:files,shell,network,tools}=this.policy;
  return{read_bytes:files.maxReadBytes,write_bytes:files.maxWriteBytes,entries_per_search:files.maxEntries,result_characters:tools.maxResultChars,...(Object.keys(tools.limits).length?{calls_per_session:tools.limits}:{}),...(Object.keys(tools.perMinute).length?{calls_per_minute:tools.perMinute}:{}),
   ...(shell.enabled?{shell:{timeout_ms:shell.timeoutMs,background_timeout_ms:shell.backgroundTimeoutMs,output_bytes:shell.maxOutputBytes,at_once:shell.maxConcurrent}}:{}),...(network.enabled?{network:{bytes:network.maxBytes,timeout_ms:network.timeoutMs,domains:network.allowDomains}}:{})};
 },
 _status_usage(){
  const jobs=[...this.jobs.values()].filter(x=>x.status==='running').length,schedules=[...this.schedules.values()].filter(x=>x.status==='pending').length;this._syncUndo();
  return{calls:this.usage.calls,errors:this.usage.errors,by_tool:Object.fromEntries([...this.usage.tools].sort((a,b)=>b[1]-a[1])),variables:this._liveVars().size,background_jobs:jobs,schedules,undo_steps:this.undo.length,redo_steps:this.redo.length,shares:this.shares.list(this.shareOwner).length,forms:this.inputs.list(this.inputOwner).length};
 },
 _status_disk(){
  return this.policy.roots.map(root=>{const{files,partial}=this._filesOf(root),trash=this._trashed().filter(x=>x.root===root).length;let bytes=0;for(const file of files.values())bytes+=fs.lstatSync(file,{throwIfNoEntry:false})?.size??0;let free;try{const st=fs.statfsSync(root);free=st.bavail*st.bsize;}catch{}return{root,files:files.size,bytes,...(partial?{partial:true}:{}),in_trash:trash,...(free===undefined?{}:{free_bytes:free})};});
 },
 _status_activity(){return this.usage.recent.slice(-10).reverse();},
 _status_health(){
  const problems=[],directory=stateDirectory();try{fs.accessSync(directory,fs.constants.W_OK);}catch(e){if(e.code!=='ENOENT')problems.push('the state directory is not writable');}
  for(const root of this.policy.roots)try{fs.accessSync(root,this.policy.fs.allowWrite?fs.constants.W_OK:fs.constants.R_OK);}catch{problems.push(`no access to ${root}`);}
  if(this.policy.shell.enabled&&isolationOf(this.policy)==='unavailable')problems.push('mizan_shell is off: no sandbox was found');
  if(this.audit?.file)try{if(!fs.lstatSync(this.audit.file).isFile())throw new Error();}catch{problems.push('the log file cannot be read');}
  const locked=this.policy.guard.mode==='off'?null:this._taintOf(this.session)??null;return{ok:!problems.length,...(problems.length?{problems}:{}),locked_after_untrusted_content:locked};
 },
 _status_versions(){return{mizan:VERSION,node:process.versions.node,platform:`${process.platform} ${process.arch}`};},

 _logRows({tool,since,errors_only=false}={}){
  if(typeof this.audit?.tail!=='function')throw new Error('audit_export_unavailable');const from=since===undefined?-Infinity:timeOf(since),name=tool===undefined?null:tool.startsWith('mizan_')?tool:`mizan_${tool}`;
  return this.audit.tail(Infinity).flatMap(line=>{try{return[JSON.parse(line)];}catch{return[];}}).filter(row=>(!name||row.tool===name)&&Date.parse(row.at)>=from&&(!errors_only||row.type==='tool_error'));
 },
 _mizan_audit_export({action='start',snapshot,offset=0,chunk_bytes=4096,limit=20,...filter}){
  if(action==='tail'){const{shown,rest}=page(this._logRows(filter).slice(-limit).reverse().map(({prev,hash,session,...row})=>row));return{entries:shown,...(rest.total?{left_out:rest.total-shown.length}:{})};}
  if(action==='summary'){
   const tools=new Map(),rows=this._logRows(filter);for(const row of rows){if(!['tool_result','tool_error'].includes(row.type))continue;const item=tools.get(row.tool)??{tool:row.tool,calls:0,errors:0,total:0,max_ms:0};item.calls++;if(row.type==='tool_error')item.errors++;item.total+=row.duration_ms??0;item.max_ms=Math.max(item.max_ms,row.duration_ms??0);tools.set(row.tool,item);}
   return{from:rows[0]?.at??null,to:rows.at(-1)?.at??null,tools:[...tools.values()].sort((a,b)=>b.calls-a.calls).map(({total,...item})=>({...item,average_ms:Math.round(total/item.calls)})),note:'Only the newest 512 KB of the log are counted.'};
  }
  if(action==='verify'){if(!this.audit?.checkpoint)throw new Error('audit_export_unavailable');const{head,entries}=this.audit.checkpoint();if(!this.audit.file)return{ok:true,entries,head,note:'This log is only kept in memory.'};return verifyAuditFile(this.audit.file,head);}
  const now=Date.now(),snapshots=this.auditSnapshots;for(const[id,row]of snapshots)if(row.expires<=now)snapshots.delete(id);
  if(action==='list')return{snapshots:[...snapshots].map(([id,row])=>({snapshot:id,bytes:row.bytes.length,expires_at:new Date(row.expires).toISOString(),expected_head:row.head}))};
  if(action==='start'){
   const text=this.audit?.export?.(8*1024*1024);if(typeof text!=='string')throw new Error('audit_export_unavailable');const checkpoint=this.audit.checkpoint?.()||{},verified=verifyAudit(text,checkpoint.head);if(!verified.ok)throw new Error(`audit_snapshot_invalid:${verified.reason}`);
   while(snapshots.size>=4)snapshots.delete(snapshots.keys().next().value);snapshot=crypto.randomBytes(16).toString('hex');offset=0;
   snapshots.set(snapshot,{bytes:Buffer.from(text,'utf8'),head:checkpoint.head||verified.head,entries:verified.entries,expires:now+15*60_000});
  }
  if(!SNAPSHOT.test(snapshot??''))throw new Error('invalid_audit_snapshot');
  if(action==='close'){const closed=snapshots.delete(snapshot);return{closed,snapshot,already_closed:!closed};}
  const row=snapshots.get(snapshot);if(!row)throw new Error('audit_snapshot_not_found');if(offset>row.bytes.length)throw new Error('audit_offset_out_of_range');
  const end=Math.min(row.bytes.length,offset+Math.min(chunk_bytes,Math.floor(this.policy.tools.maxResultChars*0.7)));
  return{snapshot,file_name:'mizan-audit.jsonl',mime_type:'application/x-ndjson',entries:row.entries,expected_head:row.head,offset,next_offset:end<row.bytes.length?end:null,done:end>=row.bytes.length,chunk_base64:row.bytes.subarray(offset,end).toString('base64')};
 },

 async _mizan_stop({title,reason,reset_environment=false,directive='end_conversation',dry_run=false,keep_vars=false,keep_jobs=false,backup=false,revoke_shares=false,note,reset_temp=true}){
  if(reset_environment&&!this.workspaceStore)throw new Error('reset_environment_needs_account_workspaces: this server works directly in the configured folders');
  if(reset_environment&&keep_jobs)throw new Error('choose_one_of: reset_environment, keep_jobs');
  if(dry_run)return{dry_run:true,reset_temp:reset_temp&&!keep_jobs,variables:keep_vars?0:this._liveVars().size,background_jobs:keep_jobs?0:[...this.jobs.values()].filter(x=>x.status==='running').length,schedules:keep_jobs?0:[...this.schedules.values()].filter(x=>x.status==='pending').length,forms:this.inputs.list(this.inputOwner).length,shares:revoke_shares?this.shares.list(this.shareOwner).length:0,reset_environment,backup};
  const saved=backup?await this.backups.create(this.policy,this.policy.roots[0],{note:cut(`mizan_stop: ${title}`,200)}):null,noted=note===undefined?null:this._mizan_memory({action:'add',text:note,tags:['stop']});
  const{variables_cleared,inputs_cleared,...environment}=reset_environment?this._rotateEnvironment({label:'stop',keepVars:keep_vars}):this._clearInteractiveState({keepVars:keep_vars,keepJobs:keep_jobs});
  const temp_reset=reset_temp&&!keep_jobs&&resetScratchTmp(stateDirectory(),this.workspaceStore?this.owner:null);
  const revoked=revoke_shares?this.shares.revokeOwner(this.shareOwner):null;this.audit?.write({type:'session_stop',reset_environment});
  return{action:'stop',title,reason,temp_reset,variables_cleared,inputs_cleared,...(saved?{backup_id:saved.backup_id}:{}),...(noted?{note_id:noted.id}:{}),...(revoked===null?{}:{shares_revoked:revoked}),environment:reset_environment?environment:null,
   directive:directive==='none'?null:{name:'end_conversation',title,reason,instruction:'Stop work and end the conversation with this title and reason. Do not start new work.'},note:'Mizan cannot close the conversation; the client has to follow the directive.'};
 },

 _notes(){
  let rows=[];
  try{const st=fs.lstatSync(this.memoryFile);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('memory_file_unsafe');fs.chmodSync(this.memoryFile,0o600);rows=JSON.parse(fs.readFileSync(this.memoryFile,'utf8'));if(!Array.isArray(rows))throw new Error('memory_corrupt');}
  catch(e){if(e.code!=='ENOENT')throw e;}
  const now=Date.now();return rows.filter(x=>!x.expires||Date.parse(x.expires)>now);
 },
 _saveNotes(rows){
  const folder=path.dirname(this.memoryFile);fs.mkdirSync(folder,{recursive:true,mode:0o700});const st=fs.lstatSync(folder);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('memory_directory_unsafe');fs.chmodSync(folder,0o700);
  atomicWrite(this.memoryFile,Buffer.from(JSON.stringify(rows,null,2)+'\n'),{overwrite:fs.existsSync(this.memoryFile)});
 },
 _mizan_memory({action,id,text,query,confirm,offset=0,tags,pin,expires_days,since,path:file}){
  let rows=this._notes();const checkText=()=>{if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>MAX_NOTE_BYTES)throw new Error('memory_text_required_max_4kb');};
  if(['list','search','export'].includes(action)){
   if(action==='search'&&!query&&!tags)throw new Error('query_required');const words=(query??'').toLowerCase(),wanted=tags?tagsOf(tags):[],from=since===undefined?-Infinity:timeOf(since);
   const found=rows.filter(x=>x.text.toLowerCase().includes(words)&&wanted.every(tag=>x.tags?.includes(tag))&&Date.parse(x.updated??x.created)>=from).reverse(),sorted=[...found.filter(x=>x.pinned),...found.filter(x=>!x.pinned)];
   if(action!=='export'){const{shown,rest}=page(sorted,{offset});return{notes:shown,...rest};}
   if(!file)throw new Error('path_required');if(!sorted.length)throw new Error('no_notes_to_export');
   return{notes:sorted.length,...this._saveTo(file,`${sorted.map(x=>`## ${x.created}${x.pinned?' (pinned)':''}${x.tags?.length?` [${x.tags.join(', ')}]`:''}\n\n${x.text.trim()}\n`).join('\n')}`)};
  }
  const expires=expires_days?new Date(Date.now()+expires_days*DAY).toISOString():undefined;
  if(action==='add'){
   checkText();if(rows.length>=MAX_NOTES){const oldest=rows.findIndex(x=>!x.pinned);if(oldest<0)throw new Error('memory_full: all notes are pinned');rows.splice(oldest,1);}
   const item={id:crypto.randomBytes(16).toString('hex'),created:new Date().toISOString(),text,...(tags?{tags:tagsOf(tags)}:{}),...(pin?{pinned:true}:{}),...(expires?{expires}:{})};this._saveNotes([...rows,item]);return{id:item.id,stored:true,...(expires?{expires}:{})};
  }
  if(action==='clear'){if(confirm!==true)throw new Error('clear_requires_confirm_true');this._saveNotes([]);return{cleared:true};}
  const item=rows.find(x=>x.id===id);if(!item)throw new Error('memory_note_not_found');
  if(action==='delete'){this._saveNotes(rows.filter(x=>x!==item));return{deleted:true,id};}
  if(action==='update'){
   if([text,tags,pin,expires].every(x=>x===undefined))throw new Error('nothing_to_update: give text, tags, pin or expires_days');if(text!==undefined){checkText();item.text=text;}if(tags)item.tags=tagsOf(tags);if(pin!==undefined){if(pin)item.pinned=true;else delete item.pinned;}if(expires)item.expires=expires;
   item.updated=new Date().toISOString();this._saveNotes(rows);return{updated:true,id};
  }
  throw new Error('unknown_memory_action');
 },

 _mizan_schedule({action,id,delay_seconds,tool,arguments:args={},every_seconds,times,until,save_to,note,wait_seconds=0}){
  const view=({timer,ends,session,guardSession,...item})=>item,owns=item=>item.session===this.session,find=()=>{const item=this.schedules.get(id);if(!item||!owns(item))throw new Error('schedule_not_found');return item;};
  if(action==='list')return[...this.schedules.values()].filter(owns).map(({result,...item})=>view(item));
  if(action==='get')return this._waitForSchedule(find(),wait_seconds).then(view);
  if(action==='cancel'){const item=find();if(item.status!=='pending'&&!(item.status==='running'&&item.every_seconds))throw new Error(`schedule_not_pending: it is ${item.status}`);clearTimeout(item.timer);item.status='cancelled';item.completed_at=new Date().toISOString();return{id,status:item.status};}
  if(action==='run'){const item=find();if(item.status!=='pending')throw new Error(`schedule_not_pending: it is ${item.status}`);clearTimeout(item.timer);return this._runSchedule(item).then(()=>view(item));}
  if(action!=='create')throw new Error('unknown_schedule_action');
  const definition=this.definitions().find(t=>t.name===tool);if(!READ_ONLY.has(tool)||!definition)throw new Error('schedule_allows_read_only_tools_only');validateToolArguments(definition,args);
  if(delay_seconds===undefined&&every_seconds===undefined)throw new Error('delay_out_of_range: delay_seconds or every_seconds is required');if((times!==undefined||until!==undefined)&&every_seconds===undefined)throw new Error('every_seconds_required');if(save_to!==undefined){this._require('mizan_write');resolveSafe(this.policy,save_to,{write:true,allowMissing:true});}
  if([...this.schedules.values()].filter(x=>x.status==='pending'&&owns(x)).length>=10||[...this.schedules.values()].filter(x=>x.status==='pending').length>=50/* AI-assisted fix (Claude): new sessions must not add timers without end */)throw new Error('schedule_limit');for(const[old,row]of this.schedules)if(this.schedules.size>=50&&!['pending','running'].includes(row.status))this.schedules.delete(old);
  const now=Date.now(),wait=(delay_seconds??every_seconds)*1000,item={id:crypto.randomBytes(16).toString('hex'),tool,arguments:args,session:this.session,guardSession:this.guardSession,...(note?{note:cut(note,200)}:{}),...(every_seconds?{every_seconds,times:times??100}:{}),...(until===undefined?{}:{until}),...(save_to===undefined?{}:{save_to}),runs:0,created_at:new Date(now).toISOString(),due_at:new Date(now+wait).toISOString(),status:'pending',result:null,ends:now+HOUR};
  this.schedules.set(item.id,item);this._arm(item,wait);return{id:item.id,due_at:item.due_at,status:item.status};
 },
 _arm(item,ms){item.due_at=new Date(Date.now()+ms).toISOString();item.timer=setTimeout(()=>{this._runSchedule(item).catch(()=>{});},ms);item.timer.unref?.();},
 async _runSchedule(item){
  const context={session:item.session,guardSession:item.guardSession};item.status='running';let failed=false;
  try{
   // Recheck at execution time: a schedule created before untrusted content
   // must not use its old authorization to write save_to later.
   this._checkTaint(item.tool,item.arguments,context.session,context.guardSession);if(item.save_to!==undefined)this._checkTaint('mizan_write',{path:item.save_to},context.session,context.guardSession);
   const result=await this.call(item.tool,item.arguments,context),text=result.content?.filter(x=>x.type==='text').map(x=>x.text).join('\n')??'';failed=Boolean(result.isError);item.result=text.slice(0,5000);if(!failed&&item.until!==undefined&&text.includes(item.until))item.found=true;if(!failed&&item.save_to!==undefined)try{this._saveTo(item.save_to,text,context);}catch(e){item.save_error=e.message;}
  }
  catch(e){failed=true;item.result=String(e.message);}
  item.runs++;item.completed_at=new Date().toISOString();if(item.status==='cancelled')return;
  const next=item.every_seconds*1000;
  // A repeated call goes on after an error: a page that is not there yet may be what it waits for.
  if(item.every_seconds&&!item.found&&item.runs<item.times&&Date.now()+next<=item.ends&&this.schedules.has(item.id)){item.status='pending';this._arm(item,next);return;}
  item.status=failed?'failed':'completed';
 },
 async _waitForSchedule(item,seconds){const runs=item.runs;for(const end=Date.now()+seconds*1000;['pending','running'].includes(item.status)&&item.runs===runs&&Date.now()<end;)await pause(Math.min(200,end-Date.now()));return item;},

 _mizan_fetch(args){return fetchPage(this.policy,args);},
 _mizan_fetch_html(args){return fetchHtml(this.policy,args);},
 _mizan_image_search(args){return imageSearch(this.policy,args);},

 _mizan_share({action='create',path:input,paths,name,id,ttl_minutes=10,...options}){
  const{shares,shareOwner:owner}=this;if(action==='list')return{shares:shares.list(owner)};if(action==='revoke')return shares.revoke(owner,id);if(action==='revoke_all')return{revoked:shares.revokeOwner(owner)};if(action==='extend')return shares.extend(owner,id,ttl_minutes);
  if(!onlyOne({path:input,paths},'path','paths'))throw new Error('path_required');if(paths&&name!==undefined)throw new Error('name_needs_one_file');
  const made=[];try{for(const one of paths??[input])made.push(shares.create(this.policy,owner,{path:one,name,ttl_minutes,...options},this.shareBaseUrl));}
  catch(e){for(const row of made)shares.revoke(owner,JSON.parse(row.content[0].text).id);throw e;}
  return{content:made.flatMap(x=>x.content)};
 },
 shareResources(){return this.shares.resources(this.shareOwner);},
 readShareResource(uri){return this.shares.readResource(this.shareOwner,uri);},

 async _inputAction(mode,args){
  const{inputs,inputOwner:owner,inputBaseUrl:base}=this,action=args.action??(args.request_id?'get':'create'),id=args.request_id,wait=args.wait_seconds??0;
  if(action==='list')return{requests:inputs.list(owner)};if(action==='cancel')return inputs.cancel(owner,id);if(action==='clear')return{cleared:inputs.clear(owner,id)};
  if(args.to_vars)this._require('mizan_add_var');
  if(action==='create'){if(wait)throw new Error('create_returns_link_before_waiting; call get with wait_seconds after showing it');const created=inputs.create(owner,base,args,{mode});if(args.to_vars)inputs.get(owner,created.request_id).toVars=true;const value={...created,message:`If the chat does not show the form, give the user the url. Then call again with request_id ${created.request_id} and wait_seconds.`};
   // _meta is for the form view; clients do not put it into the context of the model.
   return{content:[{type:'text',text:JSON.stringify(value)}],_meta:{[FORM_META]:inputs.form(inputs.get(owner,created.request_id),base)}};}
  let r=inputs.get(owner,id);if(wait&&r.status==='pending')r=await inputs.wait(owner,r.id,wait*1000);
  const answer={...inputs.view(r),...(r.status==='pending'?{url:`${base}/ui/input/${r.id}`}:{})};if(r.status!=='ready'||!(args.to_vars??r.toVars))return answer;
  try{const rows=Object.entries(inputs.open(r)).map(([name,value])=>({name,value}));return{...answer,variables:rows.length?this._setVars(rows,{overwrite:true}):[]};}catch(e){return{...answer,variables_error:e.message};}
 },
 readFormResource(){if(this._unavailable('mizan_ask')&&this._unavailable('mizan_user_input'))throw new Error('form_resource_unavailable');return formResource(this.inputBaseUrl);},
 _mizan_ask(args){return this._inputAction('ask',args);},
 _mizan_user_input(args){return this._inputAction('input',args);},
};
