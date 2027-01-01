// AI-written (Claude). Runs the server behind the relay until the job's time budget ends.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {findCloudflared,openTunnel,reachable} from '../../src/tunnel.js';
import {validatePolicy} from '../../src/policy.js';

const CLI=fileURLToPath(new URL('../../src/cli.js',import.meta.url));
const HEALTH_EVERY_MS=24_000;   // the relay's /healthz is asked this often while the server runs
const HEALTH_LIMIT=3;           // this many failed checks in a row end the run

// Plain objects merge; arrays and other values replace what was there.
const merge=(base,extra)=>{
 const out={...base};
 for(const [key,value] of Object.entries(extra)){
  out[key]=value&&typeof value==='object'&&!Array.isArray(value)&&base[key]&&typeof base[key]==='object'&&!Array.isArray(base[key])?merge(base[key],value):value;
 }
 return out;
};

/** The policy of the server. MIZAN_POLICY (a repository variable, JSON) changes it; the settings below stay as they are. */
export function settings(env){
 const need=name=>{const v=env[name]?.trim();if(!v)throw new Error(`${name} is missing`);return v;};
 const relay=new URL(need('MIZAN_RELAY_URL'));
 if(relay.protocol!=='https:'||relay.pathname!=='/')throw new Error('MIZAN_RELAY_URL must be a bare https:// address');
 if(need('MIZAN_RELAY_SECRET').length<32)throw new Error('MIZAN_RELAY_SECRET needs at least 32 characters');
 const logins=need('MIZAN_ALLOWED_LOGINS').split(',').map(x=>x.trim()).filter(Boolean);
 if(!logins.length)throw new Error('MIZAN_ALLOWED_LOGINS must name at least one account');
 if(logins.includes('*'))throw new Error('MIZAN_ALLOWED_LOGINS must name the accounts');
 need('MIZAN_GITHUB_CLIENT_SECRET');
 const data=path.resolve(need('MIZAN_DATA_DIR'));
 const work=path.join(data,'work');
 const base={profile:'open',roots:[work],fs:{allowWrite:true},shell:{enabled:true,allowCommands:['*']},network:{enabled:true,allowDomains:['*']},
  oauth:{githubClientId:need('MIZAN_GITHUB_CLIENT_ID')},session:{isolateWorkspaces:true},admin:{host:'127.0.0.1',port:8787,lockPolicy:true}};
 const overrides=parseOverrides(env.MIZAN_POLICY);
 // Who may sign in, where the files are, and the admin console are not for the variable to change.
 const merged=merge(base,overrides);
 merged.roots=[work];
 merged.admin={host:'127.0.0.1',port:8787,lockPolicy:true};
 merged.session={...merged.session,isolateWorkspaces:true};
 merged.oauth={...merged.oauth,githubClientId:base.oauth.githubClientId,allowedLogins:logins,allowedEmails:[],signup:'off',localAccounts:false};
 fs.mkdirSync(work,{recursive:true,mode:0o700});
 const policy=validatePolicy(merged);
 const minutes=Number(env.MIZAN_RUN_MINUTES||330);
 if(!(minutes>0))throw new Error('MIZAN_RUN_MINUTES must be a positive number');
 return {relay,data,policy,secret:env.MIZAN_RELAY_SECRET,minutes};
}

function parseOverrides(text){
 if(!text?.trim())return {};
 let value;
 try{value=JSON.parse(text);}catch{throw new Error('MIZAN_POLICY must be JSON, for example {"profile":"balanced"}');}
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('MIZAN_POLICY must be a JSON object');
 return value;
}

/** Asks the relay's health address every 24 seconds. It resolves with 'health' after failed checks in a row. */
export async function watchHealth(origin,{fetcher=fetch,every=HEALTH_EVERY_MS,limit=HEALTH_LIMIT,signal}={}){
 let failures=0;
 while(!signal?.aborted){
  try{await sleep(every,undefined,{signal});}catch{return 'stopped';}
  let ok=false;
  try{
   const response=await fetcher(`${origin}/healthz`,{signal:AbortSignal.timeout(10_000)});
   ok=response.status===200&&(await response.json()).ok===true;
  }catch{ok=false;}
  failures=ok?0:failures+1;
  if(failures>=limit)return 'health';
 }
 return 'stopped';
}

export async function run(env,{open=openTunnel,find=findCloudflared,wait=reachable,fetcher=fetch,start=spawn,log=console.log,healthEvery=HEALTH_EVERY_MS}={}){
 const {relay,data,policy,secret,minutes}=settings(env),state=path.join(data,'state'),config=path.join(data,'config.json');
 fs.writeFileSync(config,JSON.stringify(policy),{mode:0o600});
 const server=start(process.execPath,[CLI,'serve','--http'],
  {stdio:'inherit',env:{...env,MIZAN_CONFIG:config,MIZAN_STATE_DIR:state,MIZAN_PUBLIC_URL:relay.origin,MIZAN_CLIENT_IP_HEADER:'x-mizan-client-ip'}});
 const serverGone=new Promise(done=>server.once('exit',()=>done('server')));
 let tunnel;const timer=new AbortController();
 // A stop signal ends the run like the time budget does, so the server and the tunnel are closed first.
 let onSignal;const stopRequested=new Promise(done=>{onSignal=()=>done('time');});
 for(const name of ['SIGINT','SIGTERM'])process.once(name,onSignal);
 try{
  tunnel=await open(await find(state,log),policy.admin.port,state,{hostHeader:relay.host});
  if(env.GITHUB_ACTIONS)log(`::add-mask::${tunnel.url}`);
  if(!await wait(tunnel.url,180_000))throw new Error('the tunnel never became reachable');
  const response=await fetcher(`${relay.origin}/__relay/origin`,{method:'PUT',headers:{authorization:`Bearer ${secret}`},body:tunnel.url});
  if(response.status!==204)throw new Error(`the relay refused the address: HTTP ${response.status}`);
  log(`Serving at ${relay.origin}/mcp`);
  const health=watchHealth(relay.origin,{fetcher,every:healthEvery,signal:timer.signal});
  const ended=await Promise.race([stopRequested,serverGone,tunnel.exited.then(()=>'tunnel'),health,sleep(minutes*60_000,'time',{signal:timer.signal})]);
  if(ended==='health')throw new Error(`the health check failed ${HEALTH_LIMIT} times in a row`);
  if(ended!=='time')throw new Error(`the ${ended} stopped`);
 }finally{
  timer.abort();tunnel?.stop();
  for(const name of ['SIGINT','SIGTERM'])process.removeListener(name,onSignal);
  if(server.exitCode===null&&server.signalCode===null){server.kill('SIGTERM');await serverGone;}
 }
}
if(import.meta.filename===process.argv[1]){
 run(process.env).catch(error=>{console.error(`::error::${error.message}`);process.exitCode=1;});
}
