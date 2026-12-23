import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const keyOf=k=>crypto.createHash('sha256').update(String(k)).digest('hex');

/**
 * Short-lived sign-in state that must survive a restart. A host that stops idle or trial machines can restart the
 * process between the login page and the token exchange; with a plain Map that sign-in failed with invalid_grant.
 * Keys are bearer secrets, so only their hashes are written. Call save() after mutating a stored value.
 */
export class DurableMap {
 constructor(dir,name,expired){
  this.file=path.join(dir,'pending',`${name}.json`);this.expired=expired;this.rows=new Map();
  fs.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
  // Losing this file only means signing in again, so an unreadable one must not stop the server from starting.
  try{const st=fs.lstatSync(this.file);if(st.isFile()&&st.nlink===1)this.rows=new Map(JSON.parse(fs.readFileSync(this.file,'utf8')));}catch{}
  try{this.prune();}catch{this.rows=new Map();}
 }
 get size(){return this.rows.size;}
 get(key){return this.rows.get(keyOf(key));}
 values(){return this.rows.values();}
 set(key,value){this.rows.set(keyOf(key),value);this.save();return this;}
 delete(key){const had=this.rows.delete(keyOf(key));if(had)this.save();return had;}
 prune(){let changed=false;for(const[k,v]of this.rows)if(this.expired(v)){this.rows.delete(k);changed=true;}if(changed)this.save();}
 dropOldest(){const first=this.rows.keys().next();if(!first.done){this.rows.delete(first.value);this.save();}}
 save(){const tmp=`${this.file}.${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`;try{fs.writeFileSync(tmp,JSON.stringify([...this.rows]),{mode:0o600,flag:'wx'});fs.renameSync(tmp,this.file);}finally{fs.rmSync(tmp,{force:true});}}
}
