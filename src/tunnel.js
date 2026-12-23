import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import crypto from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';

/**
 * A public HTTPS address without an account, a domain or a router change: a Cloudflare quick tunnel.
 * cloudflared is used from PATH, else this exact release is downloaded once and checked against its SHA-256.
 */
const VERSION='2026.12.2';
const BINARIES={
 'linux-x64':['cloudflared-linux-amd64','758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
 'linux-arm64':['cloudflared-linux-arm64','4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'],
 'linux-arm':['cloudflared-linux-armhf','b27d4805874a1731e11ef0830a586e3bc522fd17530c3feecc897897fcb6d7ab'],
 'darwin-x64':['cloudflared-darwin-amd64.tgz','f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97'],
 'darwin-arm64':['cloudflared-darwin-arm64.tgz','9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3'],
 'win32-x64':['cloudflared-windows-amd64.exe','6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'],
 'win32-arm64':['cloudflared-windows-amd64.exe','6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264']
};
const ELSEWHERE='Install cloudflared yourself, set MIZAN_PUBLIC_URL to your own HTTPS address, or start without --tunnel.';

export async function download(url,sha256,target,fetcher=fetch){
 const temp=`${target}.${process.pid}.part`,hash=crypto.createHash('sha256');
 try{
  const response=await fetcher(url,{signal:AbortSignal.timeout(300_000)});if(!response.ok)throw new Error(`HTTP ${response.status}`);
  const file=fs.openSync(temp,'wx',0o600);
  try{for await(const chunk of response.body){hash.update(chunk);fs.writeSync(file,chunk);}}finally{fs.closeSync(file);}
  if(hash.digest('hex')!==sha256)throw new Error('the checksum does not match');
  fs.renameSync(temp,target);
 }finally{fs.rmSync(temp,{force:true});}
}
export async function findCloudflared(stateDir,log=()=>{}){
 if(spawnSync('cloudflared',['--version'],{stdio:'ignore',timeout:10_000}).status===0)return'cloudflared';
 const known=BINARIES[`${process.platform}-${process.arch}`];if(!known)throw Object.assign(new Error(`there is no tunnel program for ${process.platform}-${process.arch}. ${ELSEWHERE}`),{permanent:true});
 const [name,digest]=known,dir=path.join(stateDir,'bin'),binary=path.join(dir,`cloudflared-${VERSION}${process.platform==='win32'?'.exe':''}`);
 if(fs.existsSync(binary))return binary;
 fs.mkdirSync(dir,{recursive:true,mode:0o700});log(`Downloading cloudflared ${VERSION} (once)...`);
 try{
  const packed=path.join(dir,name);await download(`https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/${name}`,digest,packed);
  if(name.endsWith('.tgz')){const out=fs.mkdtempSync(path.join(dir,'unpack-'));try{if(spawnSync('tar',['-xzf',packed,'-C',out],{stdio:'ignore'}).status!==0)throw new Error('the archive could not be unpacked');fs.renameSync(path.join(out,'cloudflared'),binary);}finally{fs.rmSync(out,{recursive:true,force:true});fs.rmSync(packed,{force:true});}}
  else fs.renameSync(packed,binary);
  fs.chmodSync(binary,0o700);return binary;
 }catch(e){throw new Error(`cloudflared could not be downloaded: ${e.cause?.message||e.message}. ${ELSEWHERE}`);}
}

/** Resolves with {url, exited, stop} as soon as Cloudflare assigns the address. */
export function openTunnel(binary,port,stateDir,timeoutMs=45_000){
 // A named-tunnel configuration in the user's home would otherwise take over.
 const config=path.join(stateDir,'bin','quick-tunnel.yml');fs.mkdirSync(path.dirname(config),{recursive:true,mode:0o700});fs.writeFileSync(config,'{}\n',{mode:0o600});
 return new Promise((resolve,reject)=>{
  const child=spawn(binary,['tunnel','--config',config,'--no-autoupdate','--url',`http://127.0.0.1:${port}`],{stdio:['ignore','ignore','pipe']});
  let text='',settled=false,ended;const exited=new Promise(done=>{ended=done;}),stop=()=>child.kill();
  const fail=reason=>{if(settled)return;settled=true;clearTimeout(timer);stop();const line=text.split('\n').filter(x=>/ ERR |failed/i.test(x)).at(-1)?.replace(/^\S+ \w+ /,'');reject(new Error(`the public address could not be opened: ${line||reason}. ${ELSEWHERE}`));};
  const timer=setTimeout(()=>fail('no answer from Cloudflare'),timeoutMs);
  child.stderr.on('data',chunk=>{if(settled)return;text=(text+chunk).slice(-20_000);const url=/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(text)?.[0];if(url){settled=true;clearTimeout(timer);resolve({url,exited,stop});}});
  child.on('error',e=>{fail(e.message);ended();});child.on('exit',code=>{fail(`cloudflared ended with ${code}`);ended();});
 });
}
/**
 * Waits until the new name answers. Cloudflare publishes it seconds, at times many minutes, after the tunnel is up.
 * The question goes to a public resolver over HTTPS: a too early question to the system resolver would be remembered
 * there as "no such name".
 */
export async function reachable(url,timeoutMs,wanted=()=>true){
 const {hostname}=new URL(url);
 for(const end=Date.now()+timeoutMs;Date.now()<end&&wanted();await new Promise(done=>setTimeout(done,Math.min(2000,Math.max(0,end-Date.now()))))){
  try{
   const answer=await(await fetch(`https://cloudflare-dns.com/dns-query?name=${hostname}&type=A`,{headers:{accept:'application/dns-json'},signal:AbortSignal.timeout(5000)})).json(),address=answer.Answer?.find(x=>x.type===1)?.data;
   if(!address)continue;
   const status=await new Promise((done,fail)=>{const req=https.get(`${url}/healthz`,{timeout:5000,agent:false,lookup:(_,options,cb)=>options.all?cb(null,[{address,family:4}]):cb(null,address,4)},res=>{res.resume();done(res.statusCode);});req.on('timeout',()=>req.destroy(new Error('timeout')));req.on('error',fail);});
   if(status===200)return true;
  }catch{}
 }
 return false;
}
