import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {atomicWrite,stateDirectory} from './paths.js';
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
export class StateStore {
 constructor(dir=stateDirectory()){this.dir=path.resolve(dir);fs.mkdirSync(this.dir,{recursive:true,mode:0o700});const dirStat=fs.lstatSync(this.dir);if(!dirStat.isDirectory()||dirStat.isSymbolicLink())throw new Error('state directory must be a real directory');fs.chmodSync(this.dir,0o700);this.file=path.join(this.dir,'state.json');this.state={grants:[],clients:[],mcpSessions:[]};try{const st=fs.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw new Error('state file must be regular');this.state=JSON.parse(fs.readFileSync(this.file,'utf8'));if(!Array.isArray(this.state.grants)||!Array.isArray(this.state.clients))throw new Error('invalid state file');if(!Array.isArray(this.state.mcpSessions))this.state.mcpSessions=[];}catch(e){if(e.code!=='ENOENT')throw e;this.save();}}
 save(){const tmp=path.join(this.dir,`.state-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);const data=Buffer.from(JSON.stringify(this.state,null,2)+'\n');const fd=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL| (fs.constants.O_NOFOLLOW??0),0o600);try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}try{fs.renameSync(tmp,this.file);}finally{try{fs.unlinkSync(tmp);}catch{}}}
 /** At capacity the oldest registration without a sign-in gives way. Returns false when every client is in use. */
 addClient(client,capacity=1000){const rows=this.state.clients;if(rows.length>=capacity){const used=new Set(this.state.grants.filter(g=>(g.refreshExpires||g.expires)>Date.now()).map(g=>g.clientId)),index=rows.findIndex(x=>!used.has(x.id));if(index<0)return false;rows.splice(index,1);}rows.push(client);this.save();return true;}
 client(id){return this.state.clients.find(x=>x.id===id);}
 addGrant({access,refresh,sub,login,session,clientId,ttl=3600}){const now=Date.now();this.state.grants=this.state.grants.filter(x=>(x.refreshExpires||x.expires)>now);const g={accessHash:hash(access),refreshHash:hash(refresh),sub,login,session,clientId,created:now,expires:now+ttl*1000,refreshExpires:now+30*24*60*60*1000};this.state.grants.push(g);this.save();return g;}
 access(token){const h=hash(token),now=Date.now();return this.state.grants.find(g=>g.accessHash===h&&g.expires>now)||null;}
 refresh(token){const h=hash(token),now=Date.now();return this.state.grants.find(g=>g.refreshHash===h&&(g.refreshExpires||g.expires)>now)||null;}
 /** Finds a grant by the refresh token it had before the current one. */
 replaced(token){const h=hash(token);return this.state.grants.find(g=>g.replacedHash===h)||null;}
 rotate(g,{access,refresh,ttl=3600}){g.replacedHash=g.refreshHash;g.replacedAt=Date.now();g.accessHash=hash(access);g.refreshHash=hash(refresh);g.expires=Date.now()+ttl*1000;g.refreshExpires=Date.now()+30*24*60*60*1000;g.created=Date.now();this.save();return g;}
 addMcpSession(record){const now=Date.now();this.state.mcpSessions=this.state.mcpSessions.filter(x=>x.expires>now).slice(-9999);this.state.mcpSessions.push(record);this.save();}
 mcpSession(id){return this.state.mcpSessions.find(x=>x.id===id)||null;}
 revokeSession(session){this.state.grants=this.state.grants.filter(g=>g.session!==session);this.state.mcpSessions=this.state.mcpSessions.filter(x=>x.grantSession!==session);this.save();}
}
