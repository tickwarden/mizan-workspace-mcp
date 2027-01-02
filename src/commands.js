// Programs, background jobs and the session variables they can use. They become methods of ToolEngine.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {looksLikeCredential,readRegular,resolveSafe,sha256,stateDirectory} from './paths.js';
import {checkCommand,checkVariable} from './shell-rules.js';
import {isolationOf,sandboxCommand} from './sandbox.js';
import {checkSchemes} from './url-schemes.js';
import {containerCommand,killContainer} from './container.js';
import {openEgress} from './egress.js';
import {Output,outputs} from './excerpt.js';
import {compileGlob} from './glob.js';
import {cut,onlyOne,stamp,utf8} from './util.js';
import {splitCommand} from './command-line.js';

const MAX_VALUE=4096,MAX_VARS=32,LETTERS='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const keyOf=name=>String(name).trim().toUpperCase();
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
/** Hands on only the lines that contain a text, before anything is cut from a long output. */
class Lines{
 constructor(text,push){this.text=text.toLowerCase();this.push=push;this.rest=Buffer.alloc(0);}
 take(bytes){this.rest=Buffer.concat([this.rest,bytes]);for(let i;(i=this.rest.indexOf(10))>=0;){this.line(this.rest.subarray(0,i+1));this.rest=this.rest.subarray(i+1);}if(this.rest.length>65_536)this.end();}
 line(bytes){if(bytes.toString('utf8').toLowerCase().includes(this.text))this.push(bytes);}
 end(){if(this.rest.length)this.line(this.rest);this.rest=Buffer.alloc(0);}
}
/** The processes started by `pid`, from the outside in. In a sandbox they are what a signal is meant for, not bubblewrap itself. */
function descendants(pid){
 const children=new Map();for(const name of fs.readdirSync('/proc'))if(/^\d+$/.test(name))try{const stat=fs.readFileSync(`/proc/${name}/stat`,'utf8'),end=stat.lastIndexOf(')'),parent=Number(stat.slice(end+2).split(' ')[1]);(children.get(parent)??children.set(parent,[]).get(parent)).push({pid:Number(name),name:stat.slice(stat.indexOf('(')+1,end)});}catch{}
 const found=[...(children.get(pid)??[])];for(let i=0;i<found.length;i++)found.push(...(children.get(found[i].pid)??[]));return found;
}

export const commandTools={
 // Values of `random` are never shown, also not when a program prints them.
 _mask(text){let out=this.inputs.mask(this.inputOwner,text);for(const row of this.vars.values())if(row.random)out=out.split(row.value).join('[redacted:random variable]');return out;},
 _liveVars(){const now=Date.now();for(const[key,row]of this.vars)if(row.expires&&row.expires<=now)this.vars.delete(key);return this.vars;},
 _setVars(rows,{overwrite=false,append=false,ttl_seconds,note}={}){
  const vars=this._liveVars(),next=rows.map(({name,value,random=false})=>{
   const key=keyOf(name);checkVariable(this.policy.shell,key);const old=vars.get(key);if(old&&!overwrite&&!append)throw new Error(rows.length>1?`variable_exists: ${key}`:'variable_exists');
   if(append&&old)value=old.value+value;if(value.includes('\0'))throw new Error('variable_contains_nul');if(Buffer.byteLength(value)>MAX_VALUE)throw new Error('variable_too_large');
   return[key,{value,at:Date.now(),random:random||Boolean(append&&old?.random),...(ttl_seconds?{expires:Date.now()+ttl_seconds*1000}:{}),...(note?{note:cut(note,200)}:{})}];
  });
  if(new Set([...vars.keys(),...next.map(x=>x[0])]).size>MAX_VARS)throw new Error('variable_limit');for(const[key,row]of next)vars.set(key,row);return next.map(x=>x[0]);
 },
 _mizan_add_var({name,value,vars,from_file,random,...options}){
  onlyOne({overwrite:options.overwrite,append:options.append},'overwrite','append');
  if(vars){if(name!==undefined||value!==undefined||from_file!==undefined||random!==undefined)throw new Error('choose_one_of: name, vars');const rows=Object.entries(vars);if(!rows.length||rows.some(([,x])=>typeof x!=='string'))throw new Error('vars_must_map_names_to_text');return{names:this._setVars(rows.map(([key,text])=>({name:key,value:text})),options)};}
  if(name===undefined)throw new Error('name_required');if(!onlyOne({value,from_file,random},'value','from_file','random'))throw new Error('value_required: or from_file, random');
  if(from_file!==undefined){const r=resolveSafe(this.policy,from_file);value=utf8(readRegular(r.absolute,MAX_VALUE+2,r.root)).replace(/\r?\n$/,'');}
  if(random!==undefined)value=Array.from({length:random},()=>LETTERS[crypto.randomInt(LETTERS.length)]).join('');
  return{name:this._setVars([{name,value,random:random!==undefined}],options)[0]};
 },
 _mizan_list_vars({query,details=false,hash=false,check,format='list',sort='name'}={}){
  const vars=this._liveVars();if(check){const names=check.map(keyOf);return{present:names.filter(x=>vars.has(x)),missing:names.filter(x=>!vars.has(x))};}
  let rows=[...vars];if(query)rows=rows.filter(([key,row])=>`${key} ${row.note??''}`.toLowerCase().includes(query.toLowerCase()));rows.sort(sort==='newest'?(a,b)=>b[1].at-a[1].at:(a,b)=>a[0]<b[0]?-1:1);
  if(format==='env')return rows.map(([key,row])=>`${row.note?`# ${row.note.replace(/\s+/g,' ')}\n`:''}${key}=`).join('\n');
  if(!details&&!hash)return rows.map(x=>x[0]);
  return{variables:rows.map(([key,row])=>({name:key,...(details?{characters:row.value.length,set_at:stamp(row.at),...(row.expires?{expires_in_s:Math.ceil((row.expires-Date.now())/1000)}:{}),...(row.random?{random:true}:{}),...(row.note?{note:row.note}:{})}:{}),...(hash&&!row.random?{sha256:sha256(Buffer.from(row.value)).slice(0,12)}:{})}))};
 },
 _mizan_delete_var({name,names,pattern,all=false,older_than_minutes,must_exist=false,dry_run=false}){
  const vars=this._liveVars(),old=older_than_minutes===undefined?()=>true:key=>vars.get(key).at<Date.now()-older_than_minutes*60_000;
  if(!onlyOne({name,names,pattern,all},'name','names','pattern','all')&&older_than_minutes===undefined)throw new Error('name_required: or names, pattern, all, older_than_minutes');
  const wanted=name!==undefined?[keyOf(name)]:names?.map(keyOf),matches=pattern===undefined?null:compileGlob(pattern.toUpperCase(),{paths:false});
  const missing=wanted?.filter(x=>!vars.has(x))??[];if(must_exist&&missing.length)throw new Error(`variable_not_found: ${missing.join(', ')}`);
  const gone=(wanted??[...vars.keys()]).filter(key=>vars.has(key)&&(!matches||matches(key))&&old(key));if(dry_run)return{dry_run:true,would_delete:gone};
  for(const key of gone)vars.delete(key);return name!==undefined?{deleted:gone.length===1,name:wanted[0]}:{deleted:gone,...(missing.length?{missing}:{})};
 },

 /** The checks before a command, also used by the preflight of a call. */
 _shellArguments({argv,command,cwd='.',stdin,env={},timeout_ms,max_output_bytes,background=false,save_output}){
  const{shell}=this.policy,cap=background?shell.backgroundTimeoutMs:shell.timeoutMs;
  if(!onlyOne({argv,command},'argv','command'))throw new Error('command_required: give command or argv');
  const commands=argv?[argv]:[command].flat().map(splitCommand);
  if(commands.length>1&&(background||stdin!==undefined||save_output!==undefined))throw new Error('several_commands_cannot_use: background, stdin, save_output');
  // Every command is checked before the first one runs.
  for(const words of commands){
   if(!words[0]||/[\\/]/.test(words[0])||words.length>64||words.some(x=>x.includes('\0')))throw new Error('invalid_argv');
   checkCommand(shell,words);
  }
  for(const[name,value]of Object.entries(env)){checkVariable(shell,name);if(typeof value!=='string'||value.includes('\0')||Buffer.byteLength(value)>MAX_VALUE)throw new Error(`invalid_variable_value: ${name}`);}
  checkSchemes(shell.allowSchemes,[...commands.flat(),...Object.values(env),stdin??'']); // AI-assisted change (Claude)
  const directory=resolveSafe(this.policy,cwd,{allowRoot:true});if(!fs.statSync(directory.absolute).isDirectory())throw new Error('cwd_is_not_a_directory');
  if(timeout_ms>cap)throw new Error('timeout_exceeds_policy');
  if(max_output_bytes>shell.maxOutputBytes)throw new Error('output_limit_exceeds_policy');
  if(save_output!==undefined){this._require('mizan_write');resolveSafe(this.policy,save_output,{write:true,allowMissing:true});}
  return{commands,directory,timeout:timeout_ms??cap,limit:Math.min(max_output_bytes??8000,shell.maxOutputBytes,this.policy.tools.maxResultChars)};
 },
 _shellEnvironment(inheritVars,inheritUserInput){
  const env={},vars=this._liveVars();
  for(const name of this.policy.shell.envAllow){
   if(/TOKEN|SECRET|PASSWORD|PRIVATE|CREDENTIAL|COOKIE|KEY/i.test(name)||/^(?:NODE_OPTIONS|IFS|ENV|BASH_ENV|(?:LD|DYLD)_.*)$/i.test(name))continue;
   // The running Node comes first, because it may be installed under nvm.
   if(name==='PATH')env.PATH=process.platform==='win32'?(process.env.PATH||''):[path.dirname(process.execPath),'/usr/local/bin','/usr/bin','/bin'].join(':');
   else if(process.env[name]!==undefined)env[name]=process.env[name];
  }
  for(const name of inheritVars){const key=keyOf(name);if(!vars.has(key))throw new Error(`unknown_session_variable:${key}`);env[key]=vars.get(key).value;}
  if(inheritUserInput)Object.assign(env,this.inputs.envFor(this.inputOwner));
  for(const[name,value]of Object.entries(env))if(value.includes('\0'))throw new Error(`variable_contains_nul:${name}`);
  return env;
 },
 async _mizan_shell(args){
  const plan=this._shellArguments({...args,env:args.env??{}}),{commands}=plan;
  if(commands.length===1)return this._runProgram(commands[0],plan,args);
  // The call was counted once; every further command counts too.
  for(let i=1;i<commands.length;i++)this._spendBudget('mizan_shell');
  // The commands share the time and the room for output of one call.
  const end=Date.now()+plan.timeout,limit=Math.max(200,Math.floor(plan.limit/commands.length)),results=[];
  for(const argv of commands){
   const timeout=end-Date.now();if(timeout<=0)break;
   let result;try{result=await this._runProgram(argv,{...plan,timeout,limit},args);}catch(e){result={error:String(e.message)};}
   results.push({command:cut(argv.join(' '),300),...result});
   if(result.exit_code!==0)break;
  }
  return{results,...(results.length<commands.length?{not_run:commands.length-results.length}:{})};
 },
 async _runProgram(argv,{directory,timeout,limit},{stdin,env:extra={},inherit_vars=[],inherit_user_input=false,grep,keep='both',merge_stderr=false,save_output,background=false}){
  // When a form expires, its secrets are no longer masked in the output. A background command could outlive it.
  if(background&&inherit_user_input)throw new Error('background_cannot_inherit_user_input');if(grep==='')throw new Error('grep_is_empty');
  const env={...this._shellEnvironment(inherit_vars,inherit_user_input),...extra},{container}=this.policy.shell,box=container.enabled?`mizan-${crypto.randomBytes(8).toString('hex')}`:null;
  checkSchemes(this.policy.shell.allowSchemes,Object.values(inherit_vars.length?Object.fromEntries(Object.entries(env).filter(([name])=>inherit_vars.includes(name))):{}));
  if(this.shellActive>=this.policy.shell.maxConcurrent)throw new Error('shell_concurrency_limit');
  let egress=null,run,child,released=false;const release=()=>{if(released)return;released=true;this.shellActive--;egress?.close();};
  this.shellActive++;
  // spawn() itself throws for some arguments. Then no event will ever come to release the slot.
  try{
   if(box&&container.https)egress=await openEgress(this.policy,{onConnect:target=>this.audit?.write({type:'shell_egress',target,session:this.session})});
   run=box?containerCommand(this.policy,{argv,root:directory.root,cwd:directory.absolute,env,name:box,socketPath:egress?.socketPath,interactive:stdin!==undefined})
    :isolationOf(this.policy)==='bubblewrap'?sandboxCommand(this.policy,{argv,cwd:directory.absolute,env,stateDir:stateDirectory(),privateHome:this.workspaceStore?this.owner:null})
    :{file:argv[0],args:argv.slice(1),env};
   child=spawn(run.file,run.args,{cwd:directory.absolute,env:run.env,stdio:[stdin===undefined?'ignore':'pipe','pipe','pipe'],shell:false,detached:process.platform!=='win32'});
  }catch(error){release();throw error.code==='E2BIG'?new Error('arguments_too_long'):error;}
  // A program may end without reading what it was given.
  if(stdin!==undefined&&child.stdin){child.stdin.on('error',()=>{});child.stdin.end(stdin);}
  const stdout=new Output(limit),output={stdout,stderr:merge_stderr?stdout:new Output(limit)},mask=text=>this._mask(text),nothing=new Output(1);let timedOut=false;
  const read=(max=limit,part=keep)=>{const{stderr,...rest}=outputs(output.stdout,merge_stderr?nothing:output.stderr,max,mask,part);return merge_stderr?rest:{stdout:rest.stdout,stderr,omitted_bytes:rest.omitted_bytes};};
  const whole=[],most=this.policy.fs.maxWriteBytes;let wholeSize=0,errors='';const filters=[];
  for(const stream of ['stdout','stderr']){
   const push=bytes=>output[stream].push(bytes),filter=grep===undefined?null:new Lines(grep,push);if(filter)filters.push(filter);
   child[stream].on('data',bytes=>{if(stream==='stderr'&&errors.length<2000)errors+=bytes;if(save_output!==undefined&&wholeSize<most){whole.push(bytes.subarray(0,most-wholeSize));}wholeSize+=bytes.length;if(filter)filter.take(bytes);else push(bytes);});
  }
  const kill=()=>{
   if(box)killContainer(box);
   // No pid means the program never started. Node would then signal pid 0: this server's own process group.
   if(child.pid)try{if(process.platform!=='win32')process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL');}catch{}
   // A program that left the process group may still hold the output open, and the call would wait for it.
   setTimeout(()=>{child.stdout.destroy();child.stderr.destroy();},500).unref();
  };
  /** Asks the program to do something, without ending it by force. */
  const signal=name=>{
   if(box)return killContainer(box,name);if(!child.pid)throw new Error('job_not_running');if(process.platform==='win32'){child.kill(name);return;}
   if(!run.sandboxed){process.kill(-child.pid,name);return;}
   const inside=descendants(child.pid).filter(x=>x.name!=='bwrap');if(!inside.length)throw new Error('job_not_running');for(const x of inside)try{process.kill(x.pid,name);}catch{}
  };
  const timer=setTimeout(()=>{timedOut=true;kill();},timeout),missing=()=>new Error(`command_not_found: ${argv[0]}`);
  const save=()=>{
   if(save_output===undefined)return{};const text=mask(Buffer.concat(whole).toString('utf8'));if(looksLikeCredential(text))return{save_error:'possible_secret_detected'};
   try{return{saved:{...this._saveTo(save_output,text),...(wholeSize>most?{cut_at_bytes:most}:{})}};}catch(e){return{save_error:e.message};}
  };
  const done=new Promise((resolve,reject)=>{
   const end=(settle,value)=>{clearTimeout(timer);release();settle(value);};
   child.on('error',error=>end(reject,error.code==='ENOENT'?missing():error));
   child.on('close',(code,sig)=>{for(const filter of filters)filter.end();if(run.sandboxed&&code===1&&/^bwrap: execvp .*: No such file or directory\n?$/.test(errors))return end(reject,missing());end(resolve,{exit_code:code,signal:sig,timed_out:timedOut,...read(),...save()});});
  });
  if(!background)return await done;
  this._pruneJobs();
  const job={id:crypto.randomBytes(8).toString('hex'),command:argv.join(' '),started_at:new Date().toISOString(),status:'running',result:null,kill,signal,merged:merge_stderr,output:()=>read(Math.min(limit,4000)),streams:merge_stderr?[['stdout',output.stdout]]:Object.entries(output),seen:{stdout:0,stderr:0}};this.jobs.set(job.id,job);
  job.done=done.then(result=>{job.result=result;if(job.status!=='killed')job.status=result.timed_out?'timed_out':'exited';},error=>{job.result={error:String(error.message)};job.status='failed';}).then(()=>{job.ended_at=new Date().toISOString();});
  return{job_id:job.id,status:'running',note:'Poll with mizan_jobs action:get.'};
 },
 _pruneJobs(){for(const[id,job]of this.jobs){if(this.jobs.size<16)break;if(job.status!=='running')this.jobs.delete(id);}},
 async _mizan_jobs({action='list',job_id,wait_seconds=0,until,new_only=false,grep,signal='SIGTERM'}){
  const view=({id,command,started_at,ended_at,status})=>({job_id:id,command:cut(command,300),started_at,...(ended_at?{ended_at}:{}),status});
  if(action==='list')return[...this.jobs.values()].map(view);
  if(action==='clear'){const done=[...this.jobs.values()].filter(x=>x.status!=='running'&&(!job_id||x.id===job_id));for(const job of done)this.jobs.delete(job.id);return{cleared:done.length,running:[...this.jobs.values()].filter(x=>x.status==='running').length};}
  const job=this.jobs.get(job_id);if(!job)throw new Error('job_not_found');
  if(action==='kill'){if(job.status==='running'){job.status='killed';job.kill();}return view(job);}
  if(action==='signal'){if(job.status!=='running')throw new Error(`job_not_running: it is ${job.status}`);job.signal(signal);return{...view(job),signal_sent:signal};}
  const mask=text=>this._mask(text),all=stream=>stream.since(0,mask,true).text,has=()=>job.streams.some(([,stream])=>all(stream).includes(until));let found=until===undefined?undefined:has();
  for(const end=Date.now()+wait_seconds*1000;job.status==='running'&&!found&&Date.now()<end;found=until===undefined?undefined:has())await Promise.race([job.done,wait(Math.min(200,end-Date.now()))]);
  if(job.status!=='running'&&!job.result)await job.done;
  const extra=until===undefined?{}:{found},room=Math.min(4000,this.policy.tools.maxResultChars),ended=job.status!=='running',facts=job.result?Object.fromEntries(Object.entries(job.result).filter(([key])=>!['stdout','stderr','omitted_bytes'].includes(key))):{};
  if(!new_only&&grep===undefined)return{...view(job),...extra,...(job.result??job.output())};
  const parts={};for(const[name,stream]of job.streams){
   const{text,next,missed}=stream.since(new_only?job.seen[name]:0,mask,ended);let shown=text;if(new_only)job.seen[name]=next;
   if(grep!==undefined)shown=shown.split('\n').filter(line=>line.toLowerCase().includes(grep.toLowerCase())).map(line=>cut(line,500)).join('\n');
   const left=missed+Math.max(0,shown.length-room);parts[name]=shown.length>room?shown.slice(-room):shown;if(left)parts.omitted_bytes=(parts.omitted_bytes??0)+left;
  }
  return{...view(job),...extra,...facts,...parts};
 },
};
