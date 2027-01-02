import path from 'node:path';
import {sha256,stateDirectory} from './paths.js';
import {isolationOf} from './sandbox.js';
import {loadToolPreferences} from './preferences.js';
import {scanResult} from './injection-scan.js';
import {ShareStore} from './share.js';
import {InputStore} from './input.js';
import {WorkspaceBackups} from './backup.js';
import {ACCOUNT_WORKSPACE_TOOLS,EXTERNAL_SOURCES,FORM_TOOLS,SHELL_TOOLS,WRITE_TOOLS,locksWhenTainted,toolDefinitions,validateToolArguments} from './definitions.js';
import {fileTools} from './files.js';
import {trashTools} from './trash.js';
import {commandTools} from './commands.js';
import {environmentTools} from './environments.js';
import {sessionTools} from './session.js';

export {advertised,toolDefinitions} from './definitions.js';

const out=text=>({content:[{type:'text',text:String(text)}]}),KEPT_CALLS=20;
const names=()=>toolDefinitions().map(x=>x.name);
// Read-only policies cover persistent workspace, note, backup and recovery
// changes too, not just the file tools whose names are in WRITE_TOOLS.
function persistentWrite(name,args={}){
 if(WRITE_TOOLS.has(name))return true;
 if(name==='mizan_workspace')return!['list','current','environments','compare','stats','recent',undefined].includes(args.action);
 if(name==='mizan_new_environment')return!args.dry_run;
 // Stopping, revoking links and reading notes stay possible (AI-assisted fix, Claude).
 if(name==='mizan_memory')return!(['list','search'].includes(args.action)||(args.action==='export'&&args.path===undefined));
 if(name==='mizan_stop')return!args.dry_run&&Boolean(args.reset_environment||args.backup||args.note!==undefined);
 if(name==='mizan_share')return!['list','revoke','revoke_all'].includes(args.action??'create');
 if(name==='mizan_workspace_backup')return!['list','verify','files','read','diff'].includes(args.action??'create');
 return false;
}
// Calls of the last minute per policy, so that a new session does not start with a fresh budget.
// AI-assisted fix (Claude): counted per account, so one account cannot use up the budget of another.
const rateWindows=new WeakMap();

/** One sign-in: what it may use, what it has started, and the checks around every call. The tools themselves are mixed in below. */
export class ToolEngine {
 constructor(policy,audit,{owner='stdio',session='local',guardSession,disabled=[],shares=null,shareOwner=owner,shareBaseUrl=null,inputs=null,inputOwner=shareOwner,inputBaseUrl=shareBaseUrl,workspaceStore=null,workspaceIdentity=null,workspaceId=null}={}){
  Object.assign(this,{policy,audit,owner,session,guardSession,shareOwner,shareBaseUrl,inputOwner,inputBaseUrl,workspaceStore,workspaceIdentity,workspaceId,shares:shares??new ShareStore(),inputs:inputs??new InputStore()});
  this.operatorDisabled=new Set(policy.tools.disabled);this.userDisabled=new Set([...disabled,...loadToolPreferences(owner,names())]);this._combineDisabled();
  this.auditSnapshots=new Map();this.undo=[];this.redo=[];this.vars=new Map();this.schedules=new Map();this.jobs=new Map();this.shellActive=0;
  this.taints=new Map();/* guard state per MCP session: one engine now serves every conversation of a grant */this.toolCalls=new Map();this.usage={calls:0,errors:0,tools:new Map(),recent:[]};
  this._syncUndo();const stateDir=stateDirectory();this.memoryFile=path.join(stateDir,'memory',`${sha256(Buffer.from(String(owner))).slice(0,32)}.json`);this.backups=new WorkspaceBackups(stateDir,owner,policy.roots);
 }
 _combineDisabled(){this.userDisabled.delete('mizan_status');this.disabled=new Set([...this.operatorDisabled,...this.userDisabled]);}
 refreshPreferences(){this.userDisabled=loadToolPreferences(this.owner,names());this._combineDisabled();}
 /** Why a tool cannot be used now, or null. The tool list and the check before a call share this answer. */
 _unavailable(name){
  if(this.disabled.has(name))return'tool_disabled';
  if(WRITE_TOOLS.has(name)&&!this.policy.fs.allowWrite)return'write_disabled';
  if(SHELL_TOOLS.has(name)){if(!this.policy.shell.enabled)return'shell_disabled';const isolation=isolationOf(this.policy);if(isolation==='unavailable'||isolation==='none'&&this.workspaceStore&&this.policy.shell.sandbox==='auto')return'shell_sandbox_unavailable';/* AI-assisted change (Claude): accounts never share an open shell */}
  if(EXTERNAL_SOURCES.has(name)&&!this.policy.network.enabled)return'network_disabled';
  if(FORM_TOOLS.has(name)&&!this.inputBaseUrl)return'interactive_tools_require_http';
  if(name==='mizan_transfer_file'&&!this.policy.transfer.sources.length)return'transfer_sources_not_configured';
  if(ACCOUNT_WORKSPACE_TOOLS.has(name)&&!this.workspaceStore)return'workspace_store_unavailable';
  return null;
 }
 /** For a tool that does the work of another one on the side: both have to be allowed. */
 _require(name){const reason=this._unavailable(name);if(reason)throw new Error(reason==='tool_disabled'?`tool_disabled: ${name}`:reason);}
 definitions(){return toolDefinitions().filter(tool=>!this._unavailable(tool.name));}
 _preflight(name,args,definition){const reason=this._unavailable(name);if(reason)throw new Error(reason);validateToolArguments(definition,args);if(!this.policy.fs.allowWrite&&persistentWrite(name,args))throw new Error('write_disabled');if(name==='mizan_shell')this._shellArguments(args);}
 // AI-assisted fix (Claude): the lock belongs to one MCP session, so a new conversation starts unlocked. Requests
 // without a session header (session === guardSession) see every lock of the grant, and their own locks apply to all.
 _taintOf(session,guardSession=this.guardSession){const shared=guardSession===undefined?undefined:this.taints.get(session===guardSession?`any:${guardSession}`:guardSession),own=this.taints.get(session);return own==='suspect'||shared==='suspect'?'suspect':own??shared;}
 _checkTaint(name,args,session,guardSession){const taint=this._taintOf(session,guardSession);if(this.policy.guard.mode==='off'||!taint)return;if(locksWhenTainted(name,args)||(taint==='suspect'&&EXTERNAL_SOURCES.has(name)))throw new Error('locked_after_untrusted_content');}
 _markTaint(name,result,session,guardSession=this.guardSession){const mode=this.policy.guard.mode;if(mode==='off')return;const suspect=scanResult(result).hits.length>0;if(!suspect&&!(mode==='external'&&EXTERNAL_SOURCES.has(name)))return;for(const key of guardSession===undefined?[session]:[session,`any:${guardSession}`]){if(this.taints.size>=1000&&!this.taints.has(key))this.taints.delete(this.taints.keys().next().value);this.taints.set(key,suspect?'suspect':this.taints.get(key)??'external');}}
 // AI-assisted change (Claude): optional per-session call budgets (policy tools.limits).
 _spendBudget(name){
  const{perMinute:rate,limits}=this.policy.tools;
  if(Object.hasOwn(rate,name)){let hits=rateWindows.get(this.policy.tools);if(!hits)rateWindows.set(this.policy.tools,hits=new Map());const key=`${this.owner}\0${name}`,now=Date.now(),recent=(hits.get(key)??[]).filter(t=>now-t<60_000);if(recent.length>=rate[name])throw new Error('tool_rate_limited');recent.push(now);hits.set(key,recent);}
  if(!Object.hasOwn(limits,name))return;const used=this.toolCalls.get(name)??0;if(used>=limits[name])throw new Error('tool_call_limit_reached');this.toolCalls.set(name,used+1);
 }
 /** The tools keep to the limit themselves and say how to go on. This only catches what they missed. */
 _bounded(result){const max=this.policy.tools.maxResultChars;return{...result,content:result.content.map(item=>item.type==='text'&&item.text.length>max+4000?{...item,text:`${item.text.slice(0,max)}\n[cut: ${item.text.length-max} more characters. Ask for less.]`}:item)};}
 _count(name,started,error){const{usage}=this;usage.calls++;if(error)usage.errors++;usage.tools.set(name,(usage.tools.get(name)??0)+1);usage.recent.push({tool:name,at:new Date(started).toISOString(),ms:Date.now()-started,...(error?{error:error.slice(0,100)}:{})});if(usage.recent.length>KEPT_CALLS)usage.recent.shift();}
 async call(name,args={},context={}){
  const t0=Date.now(),session=context.session??this.session,guardSession=context.guardSession??this.guardSession,definition=toolDefinitions().find(tool=>tool.name===name);let stage='preflight';
  // Verification must remain readable when the audit chain has been damaged.
  // Fail-closed still blocks appends; only this inspection may ignore that error.
  const auditWrite=event=>{try{this.audit?.write(event);}catch(e){if(name!=='mizan_audit_export'||args.action!=='verify'||!String(e.message).startsWith('audit_write_failed:'))throw e;}};
  try{
   const f=definition&&this[`_${name}`];if(typeof f!=='function')throw new Error('unknown_tool');
   this._preflight(name,args,definition);this._checkTaint(name,args,session,guardSession);this._spendBudget(name);auditWrite({type:'tool_call',tool:name,session});stage='handler';
   const value=await f.call(this,args),result=this._bounded(value&&Array.isArray(value.content)?value:out(typeof value==='string'?value:JSON.stringify(value)));
   auditWrite({type:'tool_result',tool:name,ok:true,duration_ms:Date.now()-t0});this._markTaint(name,result,session,guardSession);this._count(name,t0);
   setImmediate(()=>{try{const{hits,bytes}=scanResult(result);if(hits.length)this.audit?.write({type:'injection_suspect',tool:name,hits,bytes});}catch{}});return result;
  }catch(e){
   const message=String(e.message).replace(/\/proc\/self\/fd\/\d+\//g,''),code=message.slice(0,100);if(definition)this._count(name,t0,message);
   try{if(stage==='preflight')this.audit?.write({type:'tool_preflight',tool:name,ok:false,code,session});this.audit?.write({type:'tool_error',tool:name,code,duration_ms:Date.now()-t0});}catch{}
   return{...out(`DENIED/ERROR: ${message}`),isError:true};
  }
 }
 // Called when a session is revoked, expired, rotated or the server stops.
 dispose(){for(const job of this.jobs.values())if(job.status==='running'){job.status='killed';job.kill();}this.jobs.clear();for(const item of this.schedules.values())clearTimeout(item.timer);this.schedules.clear();}
}
Object.assign(ToolEngine.prototype,fileTools,trashTools,commandTools,environmentTools,sessionTools);
