// AI-written (Claude). Runs the server behind the relay until the job's time budget ends.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {findCloudflared,openTunnel,reachable} from '../../src/tunnel.js';

export function settings(env){
 const need=name=>{const v=env[name]?.trim();if(!v)throw new Error(`${name} is missing`);return v;};
 const relay=new URL(need('MIZAN_RELAY_URL'));
 if(relay.protocol!=='https:'||relay.pathname!=='/')throw new Error('MIZAN_RELAY_URL must be a bare https:// address');
 if(need('MIZAN_RELAY_SECRET').length<32)throw new Error('MIZAN_RELAY_SECRET needs at least 32 characters');
 const logins=need('MIZAN_ALLOWED_LOGINS').split(',').map(x=>x.trim()).filter(Boolean);
 if(logins.includes('*'))throw new Error('MIZAN_ALLOWED_LOGINS must name the accounts');
 need('MIZAN_GITHUB_CLIENT_SECRET');
 const data=path.resolve(need('MIZAN_DATA_DIR'));
 const policy={profile:'strict',roots:[path.join(data,'work')],fs:{allowWrite:true},shell:{enabled:false},network:{enabled:false},
  oauth:{githubClientId:need('MIZAN_GITHUB_CLIENT_ID'),allowedLogins:logins,signup:'off'},session:{isolateWorkspaces:true},admin:{host:'127.0.0.1',port:8787,lockPolicy:true}};
 return {relay,data,policy,secret:env.MIZAN_RELAY_SECRET,minutes:Number(env.MIZAN_RUN_MINUTES||330)};
}

export async function run(env,{open=openTunnel,find=findCloudflared,wait=reachable,fetcher=fetch,start=spawn,log=console.log}={}){
 const {relay,data,policy,secret,minutes}=settings(env),state=path.join(data,'state'),config=path.join(data,'config.json');
 fs.mkdirSync(path.join(data,'work'),{recursive:true,mode:0o700});
 fs.writeFileSync(config,JSON.stringify(policy),{mode:0o600});
 const server=start(process.execPath,[new URL('../../src/cli.js',import.meta.url).pathname,'serve','--http'],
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
  const ended=await Promise.race([stopRequested,serverGone,tunnel.exited.then(()=>'tunnel'),sleep(minutes*60_000,'time',{signal:timer.signal})]);
  if(ended!=='time')throw new Error(`the ${ended} stopped`);
 }finally{
  timer.abort();tunnel?.stop();
  for(const name of ['SIGINT','SIGTERM'])process.removeListener(name,onSignal);
  if(server.exitCode===null&&server.signalCode===null){server.kill('SIGTERM');await serverGone;}
 }
}
if(import.meta.filename===process.argv[1])await run(process.env);
