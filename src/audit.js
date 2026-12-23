import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {atomicWrite} from './paths.js';

const ZERO='0'.repeat(64);
const hash=o=>crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');
export function verifyAudit(text,expectedHead) {
  let prev=ZERO,seq=0;
  try { for(const line of text.split('\n').filter(Boolean)){const row=JSON.parse(line),{hash:claimed,...body}=row;if(body.seq!==seq||body.prev!==prev||hash(body)!==claimed)return{ok:false,entries:seq,reason:'chain mismatch',brokenAt:seq};prev=claimed;seq++;} }
  catch(e){return{ok:false,entries:seq,reason:`invalid JSON: ${e.message}`,brokenAt:seq};}
  if(expectedHead&&expectedHead!==prev)return{ok:false,entries:seq,head:prev,reason:'checkpoint mismatch'};
  return{ok:true,entries:seq,head:prev};
}
export class AuditLog {
  constructor(file,{failClosed=true,maxBytes=64*1024*1024,rotate=true}={}) {
    this.rotate=rotate;
    this.file=file?path.resolve(file):null;this.failClosed=failClosed;this.maxBytes=maxBytes;this.prev=ZERO;this.seq=0;this.size=0;
    if(this.file)this._open();
  }
  /** A crash or a second process can damage the end of the log. That must not keep the server from starting. */
  _open(){
    fs.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
    let st;try{st=fs.lstatSync(this.file);}catch(e){if(e.code!=='ENOENT')throw e;fs.writeFileSync(this.file,'',{mode:0o600,flag:'wx'});return;}
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('audit file must be a regular single-link file');
    fs.chmodSync(this.file,0o600);
    let text=fs.readFileSync(this.file,'utf8');const complete=text.lastIndexOf('\n')+1,torn=Buffer.byteLength(text.slice(complete));
    if(torn){text=text.slice(0,complete);fs.truncateSync(this.file,Buffer.byteLength(text));}
    const checked=verifyAudit(text);
    if(checked.ok){this.prev=checked.head;this.seq=checked.entries;if(torn)this._append({type:'audit_recovered',dropped_bytes:torn});return;}
    const sealed=`${this.file}.broken-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    fs.renameSync(this.file,sealed);fs.writeFileSync(this.file,'',{mode:0o600,flag:'wx'});
    console.error(`mizan: the audit log is damaged after entry ${checked.brokenAt} (${checked.reason}). It was kept as ${path.basename(sealed)} and a new log was started.`);
    this._append({type:'segment_start',prev_segment:path.basename(sealed),broken_at:checked.brokenAt});
  }
  /** Continue from what is really in the file: several local (stdio) servers may share one log. */
  _follow(size){
    if(size===this.size)return;
    if(size===0){this.prev=ZERO;this.seq=0;return;}
    const fd=fs.openSync(this.file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
    try{const length=Math.min(size,256*1024),tail=Buffer.alloc(length);fs.readSync(fd,tail,0,length,size-length);const row=JSON.parse(tail.toString('utf8').trimEnd().split('\n').at(-1));if(typeof row.hash==='string'&&Number.isSafeInteger(row.seq)){this.prev=row.hash;this.seq=row.seq+1;}}catch{}finally{fs.closeSync(fd);}
  }
  // AI-assisted change (Claude): seal a full log and continue in a new chain instead of blocking every tool.
  _rotateIfFull(nextBytes){
    if(!this.file||!this.rotate||this.seq===0||fs.lstatSync(this.file).size+nextBytes<=this.maxBytes)return;
    const sealed=`${this.file}.${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,head=this.prev,entries=this.seq;
    fs.renameSync(this.file,sealed);fs.writeFileSync(this.file,'',{mode:0o600,flag:'wx'});this.prev=ZERO;this.seq=0;this.size=0;
    this._append({type:'segment_start',prev_segment:path.basename(sealed),prev_head:head,prev_entries:entries});
  }
  write(event) {
    try{this._rotateIfFull(Buffer.byteLength(JSON.stringify(event))+220);}catch(e){if(this.failClosed)throw new Error(`audit_write_failed: ${e.message}`);}
    return this._append(event);
  }
  _append(event) {
    try{let st=null;if(this.file){st=fs.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('audit identity changed');this._follow(st.size);}
    const body={seq:this.seq,at:new Date().toISOString(),prev:this.prev,...event};const digest=hash(body);const row=JSON.stringify({...body,hash:digest})+'\n';
    if(this.file){if(st.size+Buffer.byteLength(row)>this.maxBytes&&event.type!=='segment_start')throw new Error('audit maxBytes reached');const fd=fs.openSync(this.file,fs.constants.O_WRONLY|fs.constants.O_APPEND|(fs.constants.O_NOFOLLOW??0));try{fs.writeSync(fd,row);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}this.size=st.size+Buffer.byteLength(row);}this.prev=digest;this.seq++;return digest;}
    catch(e){if(this.failClosed)throw new Error(`audit_write_failed: ${e.message}`);return null;}
  }
  export(){if(!this.file)return'';const fd=fs.openSync(this.file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));try{const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size>this.maxBytes)throw new Error('audit_export_file_unsafe_or_too_large');return fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}}
  checkpoint(){return{entries:this.seq,head:this.prev};}
}
