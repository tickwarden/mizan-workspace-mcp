import fs from 'node:fs';
import path from 'node:path';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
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

/**
 * Resolves with {url, exited, stop, connected} as soon as Cloudflare assigns the address. The address does not work yet
 * at that time: see `reachable`. `http2` is for networks that block QUIC, which cloudflared uses by default.
 */
export function openTunnel(binary,port,stateDir,{timeoutMs=45_000,http2=false,hostHeader}={}){
 // A named-tunnel configuration in the user's home would otherwise take over.
 const config=path.join(stateDir,'bin','quick-tunnel.yml');fs.mkdirSync(path.dirname(config),{recursive:true,mode:0o700});fs.writeFileSync(config,'{}\n',{mode:0o600});
 return new Promise((resolve,reject)=>{
  const child=spawn(binary,['tunnel','--config',config,'--no-autoupdate',...(http2?['--protocol','http2']:[]),...(hostHeader?['--http-host-header',hostHeader]:[]),'--url',`http://127.0.0.1:${port}`],{stdio:['ignore','ignore','pipe']});
  let text='',settled=false,registered=false,ended;const exited=new Promise(done=>{ended=done;}),stop=()=>child.kill();
  const fail=reason=>{if(settled)return;settled=true;clearTimeout(timer);stop();const line=text.split('\n').filter(x=>/ ERR |failed/i.test(x)).at(-1)?.replace(/^\S+ \w+ /,'');reject(new Error(`the public address could not be opened: ${line||reason}. ${ELSEWHERE}`));};
  const timer=setTimeout(()=>fail('no answer from Cloudflare'),timeoutMs);
  child.stderr.on('data',chunk=>{if(settled&&registered)return;text=(text+chunk).slice(-20_000);registered||=/Registered tunnel connection/.test(text);if(settled)return;const url=/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(text)?.[0];if(url){settled=true;clearTimeout(timer);resolve({url,exited,stop,connected:()=>registered});}});
  child.on('error',e=>{fail(e.message);ended();});child.on('exit',code=>{fail(`cloudflared ended with ${code}`);ended();});
 });
}

/**
 * Asks one name server for an IPv4 address: the address, null for "no such name", or an error for no usable answer.
 * Only a server that is responsible for the name counts (AA). The question asks for no recursion (RD is off), so a
 * router that answers in place of that server does not look the name up and does not remember that it was missing.
 */
export function askNameServer(server,hostname,{port=53,timeoutMs=2000}={}){
 const id=crypto.randomBytes(2),question=Buffer.concat([...hostname.split('.').map(x=>Buffer.from([x.length,...Buffer.from(x)])),Buffer.from([0,0,1,0,1])]);
 return new Promise((resolve,reject)=>{
  const socket=dgram.createSocket('udp4'),end=(action,value)=>{clearTimeout(timer);socket.close();action(value);},timer=setTimeout(()=>end(reject,new Error('no answer')),timeoutMs);
  socket.on('error',e=>end(reject,e));
  socket.on('message',m=>{
   if(m.length<12||!m.subarray(0,2).equals(id))return;
   const code=m[3]&15;if(!(m[2]&4)||code!==0&&code!==3)return end(reject,new Error('not an answer of the responsible server'));
   let at=12+question.length;
   for(let left=m.readUInt16BE(6);left>0&&at<m.length;left--){while(m[at]&&m[at]<192)at+=m[at]+1;at+=m[at]>=192?2:1;if(at+10>m.length)break;const type=m.readUInt16BE(at),size=m.readUInt16BE(at+8);at+=10;if(type===1&&size===4&&at+4<=m.length)return end(resolve,[...m.subarray(at,at+4)].join('.'));at+=size;}
   end(resolve,null);
  });
  socket.send(Buffer.concat([id,Buffer.from([0,0,0,1,0,0,0,0,0,0]),question]),port,server);
 });
}
/**
 * Where a new name is looked up. Too early a question to an ordinary resolver is remembered there as "no such name", and
 * the address then stays dead for everyone who uses that resolver. So Cloudflare's own name servers are asked. Where
 * the network does not let such questions through, a public resolver over HTTPS is asked, late and seldom.
 */
export function nameFinder({ask=askNameServer,now=Date.now,start=now()}={}){
 let servers=null,failures=0,next=start+25_000;
 return async hostname=>{
  if(failures<3)try{
   servers??=(await Promise.race([Promise.all((await dns.resolveNs('trycloudflare.com')).map(x=>dns.resolve4(x).catch(()=>[]))),new Promise((_,fail)=>setTimeout(fail,8000,new Error('timeout')).unref())])).flat();
   if(!servers.length)throw new Error('no name servers');
   // All of them, because a resolver may ask any: the name has to be on every one.
   const found=(await Promise.allSettled(servers.slice(0,6).map(x=>ask(x,hostname)))).filter(x=>x.status==='fulfilled').map(x=>x.value);
   if(!found.length)throw new Error('no answer');failures=0;return found.every(Boolean)?found[0]:null;
  }catch{if(++failures<3)return null;}
  if(now()<next)return null;next=now()+20_000;
  const answer=await(await fetch(`https://cloudflare-dns.com/dns-query?name=${hostname}&type=A`,{headers:{accept:'application/dns-json'},signal:AbortSignal.timeout(5000)})).json();return answer.Answer?.find(x=>x.type===1)?.data??null;
 };
}
const probe=(url,address)=>new Promise((done,fail)=>{const req=https.get(`${url}/healthz`,{timeout:8000,agent:false,lookup:(_,options,cb)=>options.all?cb(null,[{address,family:4}]):cb(null,address,4)},res=>{res.resume();done(res.statusCode);});req.on('timeout',()=>req.destroy(new Error('timeout')));req.on('error',fail);});
/** Waits until a request through the public address arrives here. False if that did not happen in time. */
export async function reachable(url,timeoutMs,wanted=()=>true,{find=nameFinder(),check=probe,everyMs=1000}={}){
 const {hostname}=new URL(url);let address=null;
 for(const end=Date.now()+timeoutMs;Date.now()<end&&wanted();await new Promise(done=>setTimeout(done,Math.min(everyMs,Math.max(0,end-Date.now())))))try{address??=await find(hostname);if(address&&await check(url,address)===200)return true;}catch{}
 return false;
}
/** Whether this computer, and so the browser on it, finds the name. Only useful after `reachable`. */
export async function knownHere(url,{lookup=dns.lookup,tries=4,everyMs=1500}={}){
 for(let i=0;i<tries;i++){if(i)await new Promise(done=>setTimeout(done,everyMs));try{const{address}=await lookup(new URL(url).hostname);if(!/^(?:0\.|127\.|::1?$)/.test(address))return true;}catch{}}
 return false;
}
