// AI-written (Claude): custom domains for apps running inside a workspace.
// A hostname is routed only after its DNS TXT record proves control, and only while
// the process listening on the port runs from inside the owner's workspace.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import {resolveTxt} from 'node:dns/promises';
import {atomicWrite} from './paths.js';

const file=()=>path.join(process.env.MIZAN_STATE_DIR||path.join(os.homedir(),'.mizan'),'domains.json');
function load(){try{const rows=JSON.parse(fs.readFileSync(file(),'utf8'));if(!Array.isArray(rows))throw new Error('domains_file_invalid');return rows;}catch(e){if(e.code==='ENOENT')return[];throw e;}}
function save(rows){const f=file();fs.mkdirSync(path.dirname(f),{recursive:true,mode:0o700});atomicWrite(f,Buffer.from(JSON.stringify(rows,null,2)+'\n'),{overwrite:fs.existsSync(f)});}

export function normalizeHost(value){
 const h=String(value??'').trim().toLowerCase().replace(/\.$/,'');
 if(h.length>253||!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(h))throw new Error('invalid_hostname');
 let own='';try{own=new URL(process.env.MIZAN_PUBLIC_URL).hostname;}catch{}
 if(h===own||/(^|\.)(localhost|local|internal|fly\.dev)$/.test(h))throw new Error('hostname_reserved');
 return h;
}
function checkPort(policy,port){if(!Number.isInteger(port)||port<1024||port>65535||port===policy.admin.port)throw new Error('port_not_allowed');}
const view=r=>({hostname:r.hostname,port:r.port,enabled:r.enabled,verified:r.verified,dns_txt:{name:'_mizan.'+r.hostname,value:'mizan-verify='+r.token}});
function find(rows,owner,hostname){const h=normalizeHost(hostname),row=rows.find(r=>r.owner===owner&&r.hostname===h);if(!row)throw new Error('domain_not_found');return row;}

export function addDomain(policy,owner,root,{hostname,port}){
 const h=normalizeHost(hostname);checkPort(policy,port);const rows=load();
 if(rows.some(r=>r.hostname===h&&(r.owner===owner||r.verified)))throw new Error('domain_taken');
 if(rows.filter(r=>r.owner===owner).length>=policy.domains.maxPerAccount)throw new Error('domain_limit');
 const row={hostname:h,port,owner,root,enabled:true,verified:false,token:crypto.randomBytes(18).toString('base64url')};
 rows.push(row);save(rows);
 return{...view(row),next:'Create the TXT record, point the hostname at this server (on Fly: fly certs add '+h+'), then call mizan_get_domain.'};
}
export function listDomains(owner){return load().filter(r=>r.owner===owner).map(view);}
export async function getDomain(owner,{hostname},lookup=resolveTxt){
 let row=find(load(),owner,hostname),dns='verified';
 if(!row.verified){
  let records=[];try{records=(await lookup('_mizan.'+row.hostname)).map(x=>x.join(''));}catch(e){dns='lookup_failed:'+e.code;}
  // Reload after the await so concurrent changes are not overwritten.
  const rows=load();row=find(rows,owner,hostname);
  if(records.includes('mizan-verify='+row.token)){row.verified=true;dns='verified';save(rows.filter(r=>r===row||r.hostname!==row.hostname));}
  else if(dns==='verified')dns='txt_record_missing';
 }
 return{...view(row),dns,listening:ownsPort(row.root,row.port)};
}
export function editDomain(policy,owner,root,{hostname,port,enabled}){
 const rows=load(),row=find(rows,owner,hostname);
 if(port!==undefined){checkPort(policy,port);row.port=port;row.root=root;}
 if(enabled!==undefined)row.enabled=enabled;
 save(rows);return view(row);
}
export function removeDomain(owner,{hostname}){const rows=load(),row=find(rows,owner,hostname);save(rows.filter(r=>r!==row));return{removed:row.hostname};}

/** Linux only; anywhere /proc cannot prove ownership the answer is false. */
export function ownsPort(root,port){
 try{
  const hex=port.toString(16).toUpperCase().padStart(4,'0'),inodes=[];
  for(const table of ['/proc/net/tcp','/proc/net/tcp6']){
   let text='';try{text=fs.readFileSync(table,'utf8');}catch{continue;}
   for(const line of text.split('\n').slice(1)){const c=line.trim().split(/\s+/);if(c[3]==='0A'&&c[1].endsWith(':'+hex))inodes.push('socket:['+c[9]+']');}
  }
  if(!inodes.length)return false;
  const base=fs.realpathSync(root),owned=new Set();
  for(const pid of fs.readdirSync('/proc').filter(x=>/^\d+$/.test(x))){
   try{
    const cwd=fs.readlinkSync('/proc/'+pid+'/cwd');if(cwd!==base&&!cwd.startsWith(base+path.sep))continue;
    for(const fd of fs.readdirSync('/proc/'+pid+'/fd')){try{owned.add(fs.readlinkSync('/proc/'+pid+'/fd/'+fd));}catch{}}
   }catch{}
  }
  return inodes.every(x=>owned.has(x));
 }catch{return false;}
}

const HOP=['connection','keep-alive','proxy-authorization','proxy-authenticate','te','trailer','transfer-encoding','upgrade'];
const strip=headers=>{const out={...headers};for(const k of HOP)delete out[k];return out;};
const reply=(res,status,text)=>{res.writeHead(status,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'});res.end(text);};
/** Returns false when the Host header is not a verified, enabled app domain. */
export function proxyDomain(policy,req,res){
 if(!policy.domains.enabled)return false;
 const host=String(req.headers.host||'').toLowerCase().replace(/:\d+$/,'');
 const row=load().find(r=>r.hostname===host&&r.verified&&r.enabled);if(!row)return false;
 if(!ownsPort(row.root,row.port)){reply(res,502,'App is not running.');return true;}
 const up=http.request({host:'127.0.0.1',port:row.port,method:req.method,path:req.url,headers:{...strip(req.headers),'x-forwarded-host':host,'x-forwarded-proto':'https'},timeout:30_000},r=>{res.writeHead(r.statusCode,strip(r.headers));r.pipe(res);});
 up.on('timeout',()=>up.destroy(new Error('timeout')));
 up.on('error',()=>{if(res.headersSent)res.destroy();else reply(res,502,'App did not answer.');});
 res.on('close',()=>up.destroy());
 req.pipe(up);return true;
}
