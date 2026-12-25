import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {within} from './paths.js';
import {validatePolicy} from './policy.js';
import {isolationOf} from './sandbox.js';
import {LocalAccounts} from './accounts.js';
import {startHttpServer} from './http.js';
import {findCloudflared,openTunnel,reachable,knownHere} from './tunnel.js';

export const COMMAND=process.env.npm_command==='exec'?'npx mizan-workspace-mcp':'mizan';
const LOOPBACK=['127.0.0.1','::1','localhost'];

/** The current folder, unless it is the home folder, a file system root, read-only or holds Mizan's own state. */
export function chooseFolder(stateDir,cwd=process.cwd()){
 try{const real=fs.realpathSync(cwd);fs.accessSync(real,fs.constants.W_OK);if(!within(real,fs.realpathSync(os.homedir()))&&!within(real,path.resolve(stateDir))&&!within(path.resolve(stateDir),real))return real;}catch{}
 const folder=path.join(os.homedir(),'mizan');fs.mkdirSync(folder,{recursive:true});return folder;
}
/** The first `mizan serve --http` on a computer: one owner, one folder, everything switched on, sign-in required. */
export function writeStarterPolicy(file,stateDir){
 const raw={profile:'open',roots:[chooseFolder(stateDir)],fs:{allowWrite:true},shell:{enabled:true,allowCommands:['*']},network:{enabled:true,allowDomains:['*']},oauth:{localAccounts:true,signup:'invite'},session:{isolateWorkspaces:false},admin:{host:'127.0.0.1',port:8787}};
 validatePolicy(raw);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(raw,null,2)+'\n',{flag:'wx',mode:0o600});
}
export function randomPassword(){const alphabet='abcdefghjkmnpqrstuvwxyz23456789';return Array.from({length:20},(_,i)=>(i&&i%5===0?'-':'')+alphabet[crypto.randomInt(alphabet.length)]).join('');}
const access=p=>['read',p.fs.allowWrite&&'write',p.shell.enabled&&'shell',p.network.enabled&&'internet'].filter(Boolean).join(', ');

/** A public address is opened only for `tunnel:true`; `tunnel:false` also overrules an address set elsewhere. */
export async function serveHttp(policy,{stateDir,tunnel,log=console.error,findTunnel=findCloudflared,waitReachable=reachable,findsName=knownHere}={}){
 if(tunnel===false){
  const ignored=[!LOOPBACK.includes(policy.admin.host)&&`admin.host ${policy.admin.host}`,process.env.MIZAN_PUBLIC_URL&&'MIZAN_PUBLIC_URL'].filter(Boolean);
  if(ignored.length){log(`Because of --local, not used: ${ignored.join(', ')}`);delete process.env.MIZAN_PUBLIC_URL;policy={...policy,admin:{...policy.admin,host:'127.0.0.1'}};}
 }
 const fixedUrl=process.env.MIZAN_PUBLIC_URL,github=Boolean(policy.oauth.githubClientId&&process.env.MIZAN_GITHUB_CLIENT_SECRET),local=LOOPBACK.includes(policy.admin.host);
 // Without any way to sign in, HTTP mode is useless. Then this is a personal server: one owner, the configured folder.
 if(!policy.oauth.localAccounts&&!github&&local)policy={...policy,oauth:{...policy.oauth,localAccounts:true,signup:'invite'},session:{...policy.session,isolateWorkspaces:false}};
 const publish=Boolean(tunnel)&&local,accounts=new LocalAccounts(stateDir);
 if(tunnel&&fixedUrl)throw new Error('--tunnel and MIZAN_PUBLIC_URL exclude each other: the address is already fixed');
 const {server,summary,close}=await startHttpServer(policy,{admin:Boolean(process.env.MIZAN_ADMIN_PASSWORD),oauth:true,alsoLocal:publish});
 await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',e=>reject(e.code==='EADDRINUSE'?new Error(`port ${policy.admin.port} is in use. Mizan may already be running. Another port: ${COMMAND} policy set admin.port ${policy.admin.port+1}`):e));});
 let password=null;
 // Otherwise the first account comes from an invite of the admin console, or the policy lets visitors register.
 const needsOwner=policy.oauth.signup==='off'||policy.oauth.signup==='invite'&&!process.env.MIZAN_ADMIN_PASSWORD;
 if(policy.oauth.localAccounts&&local&&needsOwner&&!accounts.list().length&&!accounts.reserved('owner')){password=randomPassword();await accounts.create('owner',password);}

 let current=null,stopping=false,finish;const stopped=new Promise(resolve=>{finish=resolve;});
 const stop=()=>{if(stopping)return;stopping=true;current?.stop();close().then(()=>finish(0));};
 process.once('SIGINT',stop);process.once('SIGTERM',stop);process.once('SIGHUP',stop);
 const address=server.address(),here=`http://${local?'127.0.0.1':address.address}:${address.port}`;
 const announce=(base,note)=>{
  const users=policy.oauth.localAccounts?accounts.list().map(x=>x.user):[],isolation=policy.shell.enabled?isolationOf(policy):null;
  log(['','Mizan is running.','',
   `  Address   ${base}/mcp`,
   ...(password?[`  Username  owner`,`  Password  ${password}   (shown only now; a new one: ${COMMAND} account reset owner)`]:users.length&&local?[`  Username  ${users.join(', ')}   (forgot the password? ${COMMAND} account reset NAME)`]:[]),
   // The personal address is as good as the password, so it goes to a person at a terminal and not into a log file.
   ...(users.length===1&&local&&policy.oauth.connectorSignIn&&(password||process.stderr.isTTY)?[`  Or        ${base}/lc/${accounts.connector(users[0])}   (signs in without a password: keep it secret)`]:[]),
   ...(policy.session.isolateWorkspaces?[]:[`  Folder    ${policy.roots.join(', ')}`]),
   `  Access    ${access(policy)}   (change: ${COMMAND} config edit)`,
   ...(process.env.MIZAN_ADMIN_PASSWORD?[`  Admin     ${base}/admin`]:[]),
   '',...note,
   ...(isolation==='none'?['Shell commands run with all rights of this user. On Linux, install bubblewrap to hide Mizan\'s accounts and tokens from them (unprivileged user namespaces must be allowed).']:isolation==='unavailable'?['The shell is off: shell.sandbox is "require", but bubblewrap does not work here.']:[]),
   ...(users.length||github?[]:[`Nobody can sign in yet. Create an account: ${COMMAND} account add NAME`]),''].join('\n'));
  const {accounts:count,grants}=summary();log(`State: ${stateDir} (${count} local account(s), ${grants} active grant(s))`);password=null;
 };
 const connect='Claude or ChatGPT: add the address as a custom connector and sign in.';
 if(!publish){announce(fixedUrl?new URL(fixedUrl).origin:here,fixedUrl?[connect]:[`Only this computer can reach the address. Claude and ChatGPT on the web need a public one: ${COMMAND} serve --http --tunnel`]);return stopped;}

 const publishForever=async()=>{
  let binary=null,failed=false,http2=false,unanswered=0;
  for(let wait=5_000;!stopping;){
   try{
    binary??=await findTunnel(stateDir,log);log(failed?'Trying again to open a public address...':'Opening a public address...');current=await openTunnel(binary,address.port,stateDir,{http2});
   }catch(e){
    if(stopping)return;
    // The server itself works. Say why it is not public, keep it running and try again.
    if(!failed)announce(here,[`No public address: ${e.message}`,e.permanent?'Only this computer can reach the address.':'Until then only this computer can reach the address. Mizan keeps trying.']);else log(`No public address: ${e.message}`);
    if(e.permanent)return;failed=true;await sleep(wait,undefined,{ref:false});wait=Math.min(wait*2,300_000);continue;
   }
   if(stopping){current.stop();return;}
   const {url,exited,connected}=current;let open=true;exited.then(()=>{open=false;});
   // Read on every request, so the running server accepts the new name at once.
   process.env.MIZAN_PUBLIC_URL=url;process.env.MIZAN_CLIENT_IP_HEADER='cf-connecting-ip';
   const wanted=()=>open&&!stopping;log('Waiting until Cloudflare has published the address. This usually takes less than a minute...');
   // Printed too early, the address would be opened too early, and the name would then stay "not found" for a while.
   const works=await waitReachable(url,90_000,wanted);if(stopping)return;
   if(!works&&open&&++unanswered<3){log('The address does not answer. Asking for another one...');http2=!connected();current.stop();await exited;continue;}
   if(!works&&!open){log('The public address closed before it worked.');await sleep(wait,undefined,{ref:false});wait=Math.min(wait*2,300_000);continue;}
   failed=false;wait=5_000;unanswered=0;
   announce(url,[connect,...(works?[]:['','WAIT: the address does not work yet, or this network does not let Mizan check it.','      Leave this window open. \"The address works now\" appears here once it does.','']),
    ...(works&&!await findsName(url)?['','NOTE: the address works, but the DNS server of this computer does not find it. Some networks block trycloudflare.com.','      Signing in opens a page on this address in your browser. If it does not load, set the DNS server to 1.1.1.1.','']:[]),
    'The address changes when Mizan restarts. For a permanent one see "A permanent address" in the README.',`This computer can also use ${here}.`,'Ctrl+C stops the server.']);
   if(!works&&await waitReachable(url,3_600_000,wanted))log(`The address works now: ${url}/mcp`);
   await exited;if(!stopping)log('The public address closed.');
  }
 };
 publishForever().catch(e=>log(`mizan: ${e.message}`));
 return stopped;
}
