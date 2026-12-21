import crypto from 'node:crypto';
import path from 'node:path';
import {readRegular,resolveSafe,sha256} from './paths.js';

const PREFIX='mizan-share://local/';
const ID=/^[A-Za-z0-9_-]{43}$/;
const MAX_FILE=2*1024*1024,MAX_ITEMS=32,MAX_TOTAL=16*1024*1024;
const MIME={'.txt':'text/plain','.md':'text/markdown','.csv':'text/csv','.json':'application/json','.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.zip':'application/zip'};
const LIKELY_SECRET=/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{20,})\b/;
const safeName=(raw)=>{const name=String(raw||'').normalize('NFC');if(!name||name.startsWith('.')||/[\\/<>:"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name)||Buffer.byteLength(name)>180)throw new Error('invalid_share_name');return name;};
const summary=s=>({id:s.id,uri:PREFIX+s.id,name:s.name,mime_type:s.mimeType,size:s.bytes.length,sha256:s.sha256,expires_at:new Date(s.expires).toISOString()});

/** In-memory capability store. Shares expire on restart and are isolated by MCP engine identity. */
export class ShareStore{
 constructor(now=Date.now){this.now=now;this.items=new Map();}
 prune(){for(const[id,s]of this.items)if(s.expires<=this.now())this.items.delete(id);}
 forOwner(owner,id){this.prune();const s=ID.test(id||'')?this.items.get(id):undefined;if(!s||s.owner!==owner)throw new Error('share_not_found_or_expired');return s;}
 create(policy,owner,{path:input,name,ttl_minutes=10},baseUrl=null){
  if(!policy.fs.allowWrite)throw new Error('write_disabled');this.prune();
  if(this.items.size>=MAX_ITEMS)throw new Error('share_item_limit');
  const r=resolveSafe(policy,input);const max=Math.min(baseUrl?MAX_FILE:1024*1024,policy.fs.maxReadBytes);const bytes=readRegular(r.absolute,max);if(LIKELY_SECRET.test(bytes.toString('latin1')))throw new Error('possible_secret_detected');
  if([...this.items.values()].reduce((n,s)=>n+s.bytes.length,bytes.length)>MAX_TOTAL)throw new Error('share_memory_limit');
  const displayName=safeName(name??path.basename(r.absolute));if(!Number.isInteger(ttl_minutes)||ttl_minutes<1||ttl_minutes>60)throw new Error('ttl_minutes_out_of_range');
  const id=crypto.randomBytes(32).toString('base64url');const ext=path.extname(displayName).toLowerCase();const mimeType=MIME[ext]||'application/octet-stream';
  const item={id,owner,bytes,name:displayName,mimeType,sha256:sha256(bytes),expires:this.now()+ttl_minutes*60_000};this.items.set(id,item);
  const info=summary(item);const url=baseUrl?`${baseUrl}/share/${id}`:null;
  const content=[{type:'text',text:JSON.stringify({...info,...(url?{url}:{})})}];
  if(url===null)content.push({type:'resource',resource:{uri:info.uri,mimeType,blob:bytes.toString('base64')}});
  return{content};
 }
 list(owner){this.prune();return[...this.items.values()].filter(s=>s.owner===owner).map(summary);}
 revokeOwner(owner){for(const[id,s]of this.items)if(s.owner===owner)this.items.delete(id);}
 revoke(owner,id){const s=this.forOwner(owner,id);this.items.delete(s.id);return{revoked:true,id:s.id};}
 resources(owner){this.prune();return[...this.items.values()].filter(s=>s.owner===owner).map(s=>({uri:PREFIX+s.id,name:s.name,mimeType:s.mimeType,description:`SHA-256 ${s.sha256}; expires ${new Date(s.expires).toISOString()}`}));}
 readResource(owner,uri){if(typeof uri!=='string'||!uri.startsWith(PREFIX))throw new Error('resource_not_found');const id=uri.slice(PREFIX.length);const s=this.forOwner(owner,id);return{uri,mimeType:s.mimeType,blob:s.bytes.toString('base64')};}
 download(req,res,pathname){const m=/^\/share\/([A-Za-z0-9_-]{43})$/.exec(pathname);if(!m)return false;this.prune();const s=this.items.get(m[1]);const base={'cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"};if(!s){res.writeHead(404,base);res.end();return true;}if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405,{...base,allow:'GET, HEAD'});res.end();return true;}const encoded=encodeURIComponent(s.name).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());res.writeHead(200,{...base,'content-type':'application/octet-stream','content-length':s.bytes.length,'content-disposition':`attachment; filename*=UTF-8''${encoded}`});res.end(req.method==='HEAD'?undefined:s.bytes);return true;}
}
