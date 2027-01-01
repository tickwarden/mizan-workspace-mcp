import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {atomicWrite,stateDirectory} from './paths.js';
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const RETIRED_REFRESH_LIMIT=128;
function historyOf(grant){
 const rows=(Array.isArray(grant.retiredRefresh)?grant.retiredRefresh:[]).filter(row=>row&&typeof row.hash==='string');
 // Grants written by older versions have only the immediately previous hash.
 if(grant.replacedHash&&!rows.some(row=>row.hash===grant.replacedHash))rows.push({hash:grant.replacedHash,at:grant.replacedAt??0});
 return rows;
}
export class StateStore {
 constructor(dir=stateDirectory()){this.dir=path.resolve(dir);fs.mkdirSync(this.dir,{recursive:true,mode:0o700});const dirStat=fs.lstatSync(this.dir);if(!dirStat.isDirectory()||dirStat.isSymbolicLink())throw new Error('state directory must be a real directory');fs.chmodSync(this.dir,0o700);this.file=path.join(this.dir,'state.json');this.state={grants:[],clients:[],mcpSessions:[]};try{const st=fs.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('state file must be regular');this.state=JSON.parse(fs.readFileSync(this.file,'utf8'));if(!Array.isArray(this.state.grants)||!Array.isArray(this.state.clients))throw new Error('invalid state file');if(!Array.isArray(this.state.mcpSessions))this.state.mcpSessions=[];}catch(e){if(e.code!=='ENOENT')throw e;this.save();}}
 save(){const tmp=path.join(this.dir,`.state-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);const data=Buffer.from(JSON.stringify(this.state,null,2)+'\n');const fd=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL| (fs.constants.O_NOFOLLOW??0),0o600);try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}try{fs.renameSync(tmp,this.file);}finally{try{fs.unlinkSync(tmp);}catch{}}}
 /** At capacity the oldest registration without a sign-in gives way. Returns false when every client is in use. */
 addClient(client,capacity=1000){const rows=this.state.clients;if(rows.length>=capacity){const used=new Set(this.state.grants.filter(g=>(g.refreshExpires||g.expires)>Date.now()).map(g=>g.clientId)),index=rows.findIndex(x=>!used.has(x.id));if(index<0)return false;rows.splice(index,1);}rows.push(client);this.save();return true;}
 client(id){return this.state.clients.find(x=>x.id===id);}
 addGrant({access,refresh,sub,login,session,clientId,ttl=3600}){const now=Date.now();this.state.grants=this.state.grants.filter(x=>(x.refreshExpires||x.expires)>now);const g={accessHash:hash(access),refreshHash:hash(refresh),sub,login,session,clientId,created:now,expires:now+ttl*1000,refreshExpires:now+30*24*60*60*1000};this.state.grants.push(g);this.save();return g;}
 access(token){const h=hash(token),now=Date.now();return this.state.grants.find(g=>g.accessHash===h&&g.expires>now)||null;}
 refresh(token){const h=hash(token),now=Date.now();return this.state.grants.find(g=>g.refreshHash===h&&(g.refreshExpires||g.expires)>now)||null;}
 /** Finds a retired refresh token and the time at which that generation ended. */
 retired(token){if(!token)return null;const h=hash(token);for(const grant of this.state.grants){const row=historyOf(grant).find(x=>x.hash===h);if(row){const times=[row.at,grant.replacedAt].filter(x=>Number.isFinite(x)&&x>0);return{grant,replacedAt:times.length?Math.min(...times):0};}}return null;}
 /** Compatibility with callers that only need the owning grant. */
 replaced(token){return this.retired(token)?.grant??null;}
 rotate(g,{access,refresh,ttl=3600}){const now=Date.now(),old=g.refreshHash,history=historyOf(g).filter(row=>row.hash!==old);if(old)history.push({hash:old,at:now});g.retiredRefresh=history.slice(-RETIRED_REFRESH_LIMIT);if(old){g.replacedHash=old;g.replacedAt=now;}g.accessHash=hash(access);g.refreshHash=hash(refresh);g.expires=now+ttl*1000;g.refreshExpires=now+30*24*60*60*1000;g.created=now;this.save();return g;}
 addMcpSession(record){const now=Date.now();this.state.mcpSessions=this.state.mcpSessions.filter(x=>x.expires>now).slice(-9999);this.state.mcpSessions.push(record);this.save();}
 mcpSession(id){return this.state.mcpSessions.find(x=>x.id===id)||null;}
 revokeSession(session){this.state.grants=this.state.grants.filter(g=>g.session!==session);this.state.mcpSessions=this.state.mcpSessions.filter(x=>x.grantSession!==session);this.save();}
}
