import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ZERO='0'.repeat(64);
const hash=o=>crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');
function* textLines(text){for(let from=0;from<text.length;){const end=text.indexOf('\n',from),to=end<0?text.length:end;if(to>from)yield text.slice(from,to);from=to+1;}}
/** Lines of a file without loading all of it: a full log has 64 MB, and small servers have little more memory. */
function* fileLines(fd,end=Infinity){
  const block=Buffer.alloc(1024*1024);let rest=Buffer.alloc(0),at=0;
  while(at<end){
    const n=fs.readSync(fd,block,0,Math.min(block.length,end-at),at);if(!n)break;at+=n;
    const data=rest.length?Buffer.concat([rest,block.subarray(0,n)]):block.subarray(0,n);let from=0;
    for(let i;(i=data.indexOf(10,from))>=0;from=i+1)if(i>from)yield data.toString('utf8',from,i);
    rest=Buffer.from(data.subarray(from));
  }
  if(rest.length)yield rest.toString('utf8');
}
export const verifyAudit=(text,expectedHead)=>verifyLines(textLines(text),expectedHead);
export function verifyAuditFile(file,expectedHead){const fd=fs.openSync(file,fs.constants.O_RDONLY);try{return verifyLines(fileLines(fd),expectedHead);}finally{fs.closeSync(fd);}}
function verifyLines(lines,expectedHead) {
  let prev=ZERO,seq=0;
  try { for(const line of lines){const row=JSON.parse(line),{hash:claimed,...body}=row;if(body.seq!==seq||body.prev!==prev||hash(body)!==claimed)return{ok:false,entries:seq,reason:'chain mismatch',brokenAt:seq};prev=claimed;seq++;} }
  catch(e){return{ok:false,entries:seq,reason:`invalid JSON: ${e.message}`,brokenAt:seq};}
  if(expectedHead&&expectedHead!==prev)return{ok:false,entries:seq,head:prev,reason:'checkpoint mismatch'};
  return{ok:true,entries:seq,head:prev};
}
/** Where the last complete line ends. */
function lastLineEnd(fd,size){
  const block=Buffer.alloc(64*1024);
  for(let end=size;end>0;){const from=Math.max(0,end-block.length),n=fs.readSync(fd,block,0,end-from,from),i=block.subarray(0,n).lastIndexOf(10);if(i>=0)return from+i+1;end=from;}
  return 0;
}
export class AuditLog {
  constructor(file,{failClosed=true,maxBytes=64*1024*1024,rotate=true}={}) {
    this.rotate=rotate;
    this.file=file?path.resolve(file):null;this.failClosed=failClosed;this.maxBytes=maxBytes;this.prev=ZERO;this.seq=0;this.size=0;this.ino=null;this.mtimeMs=null;this.ctimeMs=null;
    if(this.file)this._open();
  }
  _mark(st){if(st){this.ino=st.ino;this.mtimeMs=st.mtimeMs;this.ctimeMs=st.ctimeMs;}}
  _open(){
    fs.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
    let st;try{st=fs.lstatSync(this.file);}catch(e){if(e.code!=='ENOENT')throw e;fs.writeFileSync(this.file,'',{mode:0o600,flag:'wx'});this._mark(fs.lstatSync(this.file));return;}
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('audit file must be a regular single-link file');
    fs.chmodSync(this.file,0o600);st=fs.lstatSync(this.file);
    let checked,torn,complete;const fd=fs.openSync(this.file,fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW??0));
    try{complete=lastLineEnd(fd,st.size);torn=st.size-complete;checked=verifyLines(fileLines(fd,complete));if(st.size&&complete===0)checked={ok:false,entries:0,reason:'incomplete trailing entry',brokenAt:0};}finally{fs.closeSync(fd);}
    if(!checked.ok){
      // AI-assisted fix (Claude): the server still starts and the log can be verified, but nothing is appended,
      // so every tool call fails closed until the damaged file is moved away and the server is restarted.
      if(this.failClosed){this.damaged=`audit_file_damaged: ${checked.reason} at entry ${checked.brokenAt}`;console.error(`mizan: ${this.damaged}`);this._mark(st);return;}
      // Recovery mode is explicit and never used by the default fail-closed policy.
      const sealed=`${this.file}.broken-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      fs.renameSync(this.file,sealed);fs.writeFileSync(this.file,'',{mode:0o600,flag:'wx'});
      console.error(`mizan: the audit log is damaged after entry ${checked.brokenAt} (${checked.reason}). It was kept as ${path.basename(sealed)} and a new log was started.`);
      this.prev=ZERO;this.seq=0;this.size=0;this.ino=null;this.mtimeMs=null;this.ctimeMs=null;
      this._append({type:'segment_start',prev_segment:path.basename(sealed),broken_at:checked.brokenAt});return;
    }
    this.prev=checked.head;this.seq=checked.entries;this.size=complete;
    if(torn){
      // A valid prefix plus an incomplete final write is the crash-recovery
      // case covered by the existing startup contract. Later external changes
      // are rejected by _follow instead of being silently accepted.
      const repair=fs.openSync(this.file,fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW??0));try{fs.ftruncateSync(repair,complete);}finally{fs.closeSync(repair);}
      st=fs.lstatSync(this.file);this.size=complete;this._mark(st);this._append({type:'audit_recovered',dropped_bytes:torn});return;
    }
    this._mark(st);
  }
  /** AI-assisted fix (Claude): several local (stdio) servers may share one log. Their appends and rotations are
   *  adopted when the chain is intact and still holds our last entry; edits and truncation are refused. */
  _follow(size,st){
    if(this.ino===null){this.size=size;this._mark(st);return;}
    const rotated=st.ino!==this.ino;
    if(!rotated&&size===this.size&&st.mtimeMs===this.mtimeMs&&st.ctimeMs===this.ctimeMs)return;
    const scan=(file,length)=>{
      const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
      try{
        const end=length??fs.fstatSync(fd).size;if(lastLineEnd(fd,end)!==end)throw new Error('audit_chain_changed');
        let first=null,known=this.seq===0;const mine=`"hash":"${this.prev}"`;
        const checked=verifyLines((function*(){for(const line of fileLines(fd,end)){first??=line;if(!known&&line.endsWith(`${mine}}`))known=true;yield line;}})());
        if(!checked.ok)throw new Error('audit_chain_changed');
        return{...checked,known,first:first&&JSON.parse(first)};
      }finally{fs.closeSync(fd);}
    };
    const now=scan(this.file,size);
    if(rotated){
      const sealed=now.first?.type==='segment_start'&&path.basename(String(now.first.prev_segment));
      if(!sealed||!scan(path.join(path.dirname(this.file),sealed)).known)throw new Error('audit identity changed');
    }else if(!now.known)throw new Error('audit_chain_changed');
    this.prev=now.head;this.seq=now.entries;this.size=size;this._mark(st);
  }
  // Seal a full log and continue in a new verifiable chain instead of blocking every tool.
  _rotateIfFull(nextBytes){
    if(!this.file||!this.rotate||this.seq===0)return;
    const st=fs.lstatSync(this.file);this._follow(st.size,st);if(st.size+nextBytes<=this.maxBytes)return;
    const sealed=`${this.file}.${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,head=this.prev,entries=this.seq;
    fs.renameSync(this.file,sealed);fs.writeFileSync(this.file,'',{mode:0o600,flag:'wx'});this.prev=ZERO;this.seq=0;this.size=0;this.ino=null;this.mtimeMs=null;this.ctimeMs=null;
    this._append({type:'segment_start',prev_segment:path.basename(sealed),prev_head:head,prev_entries:entries});
  }
  write(event) {
    if(this.damaged)throw new Error(`audit_write_failed: ${this.damaged}`);
    try{if(this.file){const st=fs.lstatSync(this.file);this._follow(st.size,st);}this._rotateIfFull(Buffer.byteLength(JSON.stringify(event))+220);}catch(e){if(this.failClosed)throw new Error(`audit_write_failed: ${e.message}`);}
    return this._append(event);
  }
  _append(event) {
    try{let st=null;if(this.file){st=fs.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('audit identity changed');this._follow(st.size,st);}
    const body={seq:this.seq,at:new Date().toISOString(),prev:this.prev,...event};const digest=hash(body);const row=JSON.stringify({...body,hash:digest})+'\n';
    if(this.file){if(st.size+Buffer.byteLength(row)>this.maxBytes&&event.type!=='segment_start')throw new Error('audit maxBytes reached');const fd=fs.openSync(this.file,fs.constants.O_WRONLY|fs.constants.O_APPEND|(fs.constants.O_NOFOLLOW??0));try{const current=fs.fstatSync(fd);if(current.ino!==st.ino||current.size!==st.size)throw new Error('audit_chain_changed');fs.writeSync(fd,row);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const after=fs.lstatSync(this.file);this.size=after.size;this._mark(after);}this.prev=digest;this.seq++;return digest;
    }
    catch(e){if(this.failClosed)throw new Error(`audit_write_failed: ${e.message}`);return null;}
  }
  export(limit=this.maxBytes){if(!this.file)return'';const fd=fs.openSync(this.file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));try{const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1)throw new Error('audit_export_file_unsafe');if(st.size>limit)throw new Error('audit_snapshot_too_large_use_local_cli');return fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}}
  /** The newest entries, read from the last 512 KB. */
  tail(count){
    if(!this.file)return[];const fd=fs.openSync(this.file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
    try{const size=fs.fstatSync(fd).size,length=Math.min(size,512*1024),part=Buffer.alloc(length);fs.readSync(fd,part,0,length,size-length);const from=length<size?part.indexOf(10)+1:0;return part.toString('utf8',from).split('\n').filter(Boolean).slice(-count);}finally{fs.closeSync(fd);}
  }
  checkpoint(){return{entries:this.seq,head:this.prev};}
}
