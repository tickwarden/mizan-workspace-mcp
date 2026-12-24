import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import {atomicWrite,looksLikeCredential,readRegular,resolveSafe,sha256} from './paths.js';

const PREFIX='mizan-share://local/';
const ID=/^[A-Za-z0-9_-]{43}$/;
const HASH=/^[a-f0-9]{64}$/;
// The limits are per sign-in, so that one account cannot use up the shares of the others. The total protects the server.
const MAX_FILE=2*1024*1024,MAX_ITEMS=32,MAX_BYTES=16*1024*1024,MAX_TOTAL=64*1024*1024,MAX_TTL_MS=60*60_000;
const MAX_RECORD_BYTES=Math.ceil(MAX_FILE*4/3)+16_384;
const MIME={'.txt':'text/plain','.md':'text/markdown','.csv':'text/csv','.json':'application/json','.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.zip':'application/zip'};
const safeName=(raw)=>{const name=String(raw||'').normalize('NFC');if(!name||name.startsWith('.')||/[\\/<>:"|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name)||Buffer.byteLength(name)>180)throw new Error('invalid_share_name');return name;};
const ownerDigest=owner=>sha256(Buffer.from(String(owner)));
const mimeFor=name=>MIME[path.extname(name).toLowerCase()]||'application/octet-stream';
// These can be shown in the browser. Everything that could run there, such as HTML and SVG, is only offered as a download.
const SHOWN=new Set(['text/plain','text/markdown','text/csv','application/json','image/png','image/jpeg','image/webp']);
const EXTRA={maxDownloads:x=>Number.isSafeInteger(x)&&x>0&&x<=1000,downloads:x=>Number.isSafeInteger(x)&&x>=0,inline:x=>typeof x==='boolean',note:x=>typeof x==='string'&&x.length<=300};
const summary=s=>({id:s.id,uri:PREFIX+s.id,name:s.name,mime_type:s.mimeType,size:s.bytes.length,sha256:s.sha256,expires_at:new Date(s.expires).toISOString(),...(s.maxDownloads?{downloads:s.downloads??0,max_downloads:s.maxDownloads}:{}),...(s.inline?{inline:true}:{}),...(s.note?{note:s.note}:{})});

/**
 * Owner-scoped snapshot capabilities. HTTP mode can persist bounded snapshots
 * in a private state directory; stdio defaults to volatile memory.
 */
export class ShareStore{
 constructor(now=Date.now,directory=null){this.now=now;this.directory=directory?path.resolve(directory):null;this.items=new Map();if(this.directory){this.prepareDirectory();this.load();}}
 prepareDirectory(){
  fs.mkdirSync(this.directory,{recursive:true,mode:0o700});let st=fs.lstatSync(this.directory);
  if(!st.isDirectory()||st.isSymbolicLink())throw new Error('share_store_directory_unsafe');
  if(process.platform!=='win32'&&(st.mode&0o077)!==0){fs.chmodSync(this.directory,0o700);st=fs.lstatSync(this.directory);if((st.mode&0o077)!==0)throw new Error('share_store_permissions_unsafe');}
 }
 recordPath(id){if(!ID.test(id||''))throw new Error('invalid_share_id');return path.join(this.directory,`${id}.json`);}
 load(){
  const now=this.now();
  for(const name of fs.readdirSync(this.directory)){
   const match=/^([A-Za-z0-9_-]{43})\.json$/.exec(name);if(!match)continue;
   const id=match[1],file=this.recordPath(id);
   try{
    const record=JSON.parse(readRegular(file,MAX_RECORD_BYTES).toString('utf8'));
    const{options={},...rest}=record||{},keys=Object.keys(rest).sort().join(',');
    if(keys!=='bytes,expires,id,mimeType,name,ownerHash,sha256,v'||!Object.entries(options).every(([key,value])=>Object.hasOwn(EXTRA,key)&&EXTRA[key](value))||record.v!==1||record.id!==id||!HASH.test(record.ownerHash)||!HASH.test(record.sha256)||!Number.isSafeInteger(record.expires))throw new Error('invalid_share_record');
    const nameSafe=safeName(record.name);if(nameSafe!==record.name||record.mimeType!==mimeFor(nameSafe)||typeof record.bytes!=='string')throw new Error('invalid_share_record');
    const bytes=Buffer.from(record.bytes,'base64');if(bytes.toString('base64')!==record.bytes||bytes.length>MAX_FILE||sha256(bytes)!==record.sha256)throw new Error('invalid_share_record');
    if(record.expires<=now){fs.unlinkSync(file);continue;}
    if(record.expires>now+MAX_TTL_MS+5*60_000)throw new Error('invalid_share_expiry');
    if(this.used()+bytes.length>MAX_TOTAL)throw new Error('share_store_capacity_exceeded');
    this.items.set(id,{id,ownerHash:record.ownerHash,bytes,name:nameSafe,mimeType:record.mimeType,sha256:record.sha256,expires:record.expires,...options});
   }catch(e){
    // One bad record must not keep the server from starting. It is set aside, never served.
    console.error(`mizan: share record ${name} ignored: ${e.message}`);try{fs.renameSync(file,`${file}.ignored`);}catch{}
   }
  }
 }
 persist(item,{overwrite=false}={}){if(!this.directory)return;const options=Object.fromEntries(Object.keys(EXTRA).filter(key=>item[key]!==undefined).map(key=>[key,item[key]]));const record={v:1,id:item.id,ownerHash:item.ownerHash,name:item.name,mimeType:item.mimeType,sha256:item.sha256,expires:item.expires,bytes:item.bytes.toString('base64'),...(Object.keys(options).length?{options}:{})};atomicWrite(this.recordPath(item.id),Buffer.from(JSON.stringify(record)),{overwrite,mode:0o600});}
 remove(item){if(this.directory){const file=this.recordPath(item.id);try{const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('share_record_unsafe');fs.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}}this.items.delete(item.id);}
 prune(){for(const item of this.items.values())if(item.expires<=this.now())this.remove(item);}
 used(ownerHash=null){let bytes=0;for(const item of this.items.values())if(!ownerHash||item.ownerHash===ownerHash)bytes+=item.bytes.length;return bytes;}
 forOwner(owner,id){this.prune();const s=ID.test(id||'')?this.items.get(id):undefined;if(!s||s.ownerHash!==ownerDigest(owner))throw new Error('share_not_found_or_expired');return s;}
 create(policy,owner,{path:input,name,ttl_minutes=10,max_downloads,inline=false,note},baseUrl=null){
  if(!input)throw new Error('path_required');
  if(!policy.fs.allowWrite)throw new Error('write_disabled');this.prune();
  const own=ownerDigest(owner),count=[...this.items.values()].filter(s=>s.ownerHash===own).length;if(count>=MAX_ITEMS)throw new Error('share_item_limit');
  const r=resolveSafe(policy,input);const max=Math.min(baseUrl?MAX_FILE:1024*1024,policy.fs.maxReadBytes);const bytes=readRegular(r.absolute,max,r.root);if(looksLikeCredential(bytes.toString('latin1')))throw new Error('possible_secret_detected');
  if(this.used(own)+bytes.length>MAX_BYTES||this.used()+bytes.length>MAX_TOTAL)throw new Error('share_memory_limit');
  const displayName=safeName(name??path.basename(r.absolute));if(!Number.isInteger(ttl_minutes)||ttl_minutes<1||ttl_minutes>60)throw new Error('ttl_minutes_out_of_range');
  let id;for(let attempts=0;attempts<4;attempts++){const candidate=crypto.randomBytes(32).toString('base64url');if(!this.items.has(candidate)&&(!this.directory||!fs.existsSync(this.recordPath(candidate)))){id=candidate;break;}}if(!id)throw new Error('share_id_generation_failed');
  const mimeType=mimeFor(displayName),item={id,ownerHash:own,bytes,name:displayName,mimeType,sha256:sha256(bytes),expires:this.now()+ttl_minutes*60_000,...(max_downloads?{maxDownloads:max_downloads,downloads:0}:{}),...(inline?{inline:true}:{}),...(note?{note:note.slice(0,200)}:{})};
  if(inline&&!SHOWN.has(mimeType))throw new Error('inline_shows_only_text_and_images: share it as a download');this.persist(item);this.items.set(id,item);
  const info=summary(item);const url=baseUrl?`${baseUrl}/share/${id}`:null;
  const content=[{type:'text',text:JSON.stringify({...info,...(url?{url}:{})})}];
  if(url===null)content.push({type:'resource',resource:{uri:info.uri,mimeType,blob:bytes.toString('base64')}});
  return{content};
 }
 extend(owner,id,ttl_minutes=10){const item=this.forOwner(owner,id);item.expires=this.now()+ttl_minutes*60_000;this.persist(item,{overwrite:true});return summary(item);}
 list(owner){this.prune();const digest=ownerDigest(owner);return[...this.items.values()].filter(s=>s.ownerHash===digest).map(summary);}
 revokeOwner(owner){const digest=ownerDigest(owner);let revoked=0;for(const item of [...this.items.values()])if(item.ownerHash===digest){this.remove(item);revoked++;}return revoked;}
 revoke(owner,id){const item=this.forOwner(owner,id);this.remove(item);return{revoked:true,id:item.id};}
 resources(owner){this.prune();const digest=ownerDigest(owner);return[...this.items.values()].filter(s=>s.ownerHash===digest).map(s=>({uri:PREFIX+s.id,name:s.name,mimeType:s.mimeType,description:`SHA-256 ${s.sha256}; expires ${new Date(s.expires).toISOString()}`}));}
 readResource(owner,uri){if(typeof uri!=='string'||!uri.startsWith(PREFIX))throw new Error('resource_not_found');const id=uri.slice(PREFIX.length),item=this.forOwner(owner,id);return{uri,mimeType:item.mimeType,blob:item.bytes.toString('base64')};}
 download(req,res,pathname){const m=/^\/share\/([A-Za-z0-9_-]{43})$/.exec(pathname);if(!m)return false;this.prune();const item=this.items.get(m[1]);const base={'cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"};if(!item){res.writeHead(404,base);res.end();return true;}if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405,{...base,allow:'GET, HEAD'});res.end();return true;}const encoded=encodeURIComponent(item.name).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());const type=item.inline?(item.mimeType.startsWith('image/')?item.mimeType:'text/plain; charset=utf-8'):'application/octet-stream';
  res.writeHead(200,{...base,'content-type':type,'content-length':item.bytes.length,'content-disposition':`${item.inline?'inline':'attachment'}; filename*=UTF-8''${encoded}`});res.end(req.method==='HEAD'?undefined:item.bytes);
  if(item.maxDownloads&&req.method==='GET'){item.downloads++;try{if(item.downloads>=item.maxDownloads)this.remove(item);else this.persist(item,{overwrite:true});}catch(e){this.items.delete(item.id);console.error(`mizan: share ${item.name}: ${e.message}`);}}
  return true;}
}
