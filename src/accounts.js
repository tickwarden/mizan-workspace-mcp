// Local accounts without GitHub. AI-assisted (Claude): adapted from hardtools src/localauth.ts
// (MIT, Copyright (c) 2026 hardtools contributors). See CREDITS.md.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {promisify} from 'node:util';
import {atomicWrite,stateDirectory} from './paths.js';

const scrypt=promisify(crypto.scrypt), USER=/^[a-z0-9][a-z0-9_.-]{2,31}$/, MAX_ACCOUNTS=200, MAX_FAILS=8, LOCK_MS=10*60_000;
// AI-assisted change (Claude): a costlier hash for new passwords; older records keep theirs until the next sign-in.
const PARAMS={N:65536,r:8,p:2,maxmem:128*1024*1024},OLD_PARAMS={N:16384,r:8,p:1,maxmem:64*1024*1024};
const paramsOf=account=>account?.kdf===2?PARAMS:OLD_PARAMS;
const name=value=>String(value??'').trim().toLowerCase();
const FAILS=new Map(); // shared, so an unlock reaches the sign-in path
const newConnector=()=>crypto.randomBytes(24).toString('base64url');
const digest=text=>crypto.createHash('sha256').update(String(text)).digest();
const codeHash=code=>crypto.createHash('sha256').update(String(code??'').toUpperCase().replace(/[^A-Z0-9]/g,'')).digest('hex');

export const ACCOUNT_ERRORS={invalid_username:'The username needs 3 to 32 characters: a-z, 0-9, dot, dash or underscore.',password_needs_12_characters:'A new password needs at least 12 characters.',password_too_long:'The password is too long.',password_contains_username:'The password must not contain the username.',password_needs_two_character_kinds:'Mix letters with numbers or symbols in the password.',invalid_invite:'This invite code is wrong, used or expired.',username_taken:'This username is taken.',account_limit:'This server accepts no more accounts.',invite_required:'New accounts need an invite code.'};
export function passwordProblem(user,password){
  const value=String(password??'');
  if(value.length<12)return'password_needs_12_characters';
  if(value.length>200)return'password_too_long';
  if(value.toLowerCase().includes(user))return'password_contains_username';
  if([/\p{L}/u,/\p{N}/u,/[^\p{L}\p{N}]/u].filter(rx=>rx.test(value)).length<2)return'password_needs_two_character_kinds';
  return null;
}

export class LocalAccounts{
  constructor(stateDir=stateDirectory()){this.dir=path.resolve(stateDir);this.file=path.join(this.dir,'local-accounts.json');}
  // Re-read every time so CLI changes apply to a running server. A corrupt file throws (fail closed).
  _load(){try{const st=fs.lstatSync(this.file);if(!st.isFile()||st.nlink!==1)throw new Error('accounts_file_unsafe');const data=JSON.parse(fs.readFileSync(this.file,'utf8'));if(!Array.isArray(data.users)||!Array.isArray(data.invites))throw new Error('accounts_file_invalid');for(const row of data.users)if(row.sealed){row.connector=this._open(row.sealed);delete row.sealed;}return data;}catch(e){if(e.code==='ENOENT')return{users:[],invites:[]};throw e;}}
  _save(data){fs.mkdirSync(this.dir,{recursive:true,mode:0o700});const stored={...data,users:data.users.map(({connector,...row})=>connector?{...row,sealed:this._seal(connector)}:row)};atomicWrite(this.file,Buffer.from(JSON.stringify(stored,null,2)+'\n'),{overwrite:fs.existsSync(this.file)});}
  // AI-written (Claude): the personal URL key signs in like a password, so it is not stored as plain text. The key file
  // lies beside the accounts: this protects a copy of the accounts file alone, not of the whole state folder.
  _key(){const file=path.join(this.dir,'accounts.key');if(!fs.existsSync(file)){fs.mkdirSync(this.dir,{recursive:true,mode:0o700});try{atomicWrite(file,crypto.randomBytes(32),{mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}}const key=fs.readFileSync(file);if(key.length!==32)throw new Error('accounts_key_invalid');return key;}
  _seal(text){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',this._key(),iv),body=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64url');}
  _open(sealed){const raw=Buffer.from(sealed,'base64url'),decipher=crypto.createDecipheriv('aes-256-gcm',this._key(),raw.subarray(0,12),{authTagLength:16});decipher.setAuthTag(raw.subarray(12,28));return decipher.update(raw.subarray(28),undefined,'utf8')+decipher.final('utf8');}
  list(){return this._load().users.map(({user,createdAt})=>({user,created_at:new Date(createdAt).toISOString()}));}
  firstVisitorMayRegister(){const data=this._load();return!data.users.length&&!data.removed?.length;}
  // AI-written fix (Claude): a removed name cannot be created again.
  reserved(user){return Boolean(this._load().removed?.includes(name(user)));}
  // Changes whenever the password changes or the account is recreated; grants are bound to it.
  version(user){return this._load().users.find(x=>x.user===name(user))?.version??null;}
  async _secret(password){const salt=crypto.randomBytes(16).toString('base64url');return{salt,hash:(await scrypt(String(password),salt,64,PARAMS)).toString('base64url'),kdf:2,version:crypto.randomBytes(12).toString('hex')};}
  async create(user,password,{invite,onlyIfEmpty=false}={}){
    const id=name(user);if(!USER.test(id))throw new Error('invalid_username');
    const problem=passwordProblem(id,password);if(problem)throw new Error(problem);
    const secret=await this._secret(password),data=this._load();
    // Check the invite before revealing whether a name is taken. No await from here to save.
    if(invite!==undefined){const i=data.invites.findIndex(x=>x.expires>Date.now()&&x.hash===codeHash(invite));if(i<0)throw new Error('invalid_invite');data.invites.splice(i,1);}
    if(onlyIfEmpty&&(data.users.length||data.removed?.length))throw new Error('invite_required');
    // A removed name stays reserved: workspaces, notes and preferences are keyed by it.
    if(data.users.some(x=>x.user===id)||data.removed?.includes(id))throw new Error('username_taken');
    if(data.users.length>=MAX_ACCOUNTS)throw new Error('account_limit');
    data.users.push({user:id,createdAt:Date.now(),connector:newConnector(),...secret});this._save(data);return id;
  }
  async verify(user,password){
    const id=name(user),now=Date.now(),key=`${this.file}\0${id}`,account=this._load().users.find(x=>x.user===id);
    let fail=FAILS.get(key);if(fail&&fail.version!==account?.version)fail=null; // a new password, also one set by another process
    if(fail&&fail.count>=MAX_FAILS&&fail.until>now)return false;
    // Count before the slow hash, so parallel guesses cannot all slip under the limit.
    // AI-assisted fix (Claude): forget the oldest entry only; clearing all would let a flood of names lift every lock.
    if(FAILS.size>10_000)FAILS.delete(FAILS.keys().next().value);
    FAILS.set(key,{count:(fail&&fail.until>now?fail.count:0)+1,until:now+LOCK_MS,version:account?.version});
    const actual=await scrypt(String(password??''),account?.salt??'no-such-account',64,account?paramsOf(account):PARAMS);
    if(account&&crypto.timingSafeEqual(actual,Buffer.from(account.hash,'base64url'))){FAILS.delete(key);
      if(account.kdf!==2){const{salt,hash,kdf}=await this._secret(password),data=this._load(),row=data.users.find(x=>x.user===id);if(row&&row.version===account.version){Object.assign(row,{salt,hash,kdf});this._save(data);}}
      return true;}
    return false;
  }
  // Whoever had the old password could also see the personal URL, so that is replaced with it.
  async setPassword(user,password){const id=name(user),problem=passwordProblem(id,password);if(problem)throw new Error(problem);const secret=await this._secret(password),data=this._load(),account=data.users.find(x=>x.user===id);if(!account)throw new Error('account_not_found');Object.assign(account,secret,{connector:newConnector()});this._save(data);}
  // AI-written (Claude): personal /lc/<key> URL. With oauth.connectorSignIn the key signs in like a password.
  connector(user){const data=this._load(),account=data.users.find(x=>x.user===name(user));if(!account)throw new Error('account_not_found');if(!account.connector){account.connector=newConnector();this._save(data);}return account.connector;}
  rotateConnector(user){const data=this._load(),account=data.users.find(x=>x.user===name(user));if(!account)throw new Error('account_not_found');account.connector=newConnector();this._save(data);return account.connector;}
  userForConnector(key){const wanted=digest(key);return this._load().users.find(x=>x.connector&&crypto.timingSafeEqual(digest(x.connector),wanted))?.user??null;}
  /** What ties a sign-in to the URL it was made with; null when the account is gone. */
  connectorMark(user){const key=this._load().users.find(x=>x.user===name(user))?.connector;return key?digest(key).toString('hex'):null;}
  /** Accounts by name with everything that a sign-in depends on. */
  marks(){return new Map(this._load().users.map(x=>[x.user,{version:x.version,connector:x.connector?digest(x.connector).toString('hex'):null}]));}
  unlock(user){const data=this._load();if(!data.users.some(x=>x.user===name(user)))throw new Error('account_not_found');FAILS.delete(`${this.file}\0${name(user)}`);}
  bumpVersion(user){const data=this._load(),account=data.users.find(x=>x.user===name(user));if(!account)throw new Error('account_not_found');account.version=crypto.randomBytes(12).toString('hex');this._save(data);}
  async resetPassword(user){const password=`${crypto.randomBytes(18).toString('base64url')}-7`;await this.setPassword(user,password);this.unlock(user);return password;}
  remove(user){const data=this._load(),before=data.users.length;data.users=data.users.filter(x=>x.user!==name(user));if(data.users.length===before)throw new Error('account_not_found');data.removed=[...new Set([...(data.removed??[]),name(user)])];this._save(data);}
  invite(hours=24){const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',code=Array.from({length:12},()=>alphabet[crypto.randomInt(alphabet.length)]).join('');const data=this._load();data.invites=data.invites.filter(x=>x.expires>Date.now()).slice(-49);data.invites.push({hash:codeHash(code),expires:Date.now()+hours*3600_000});this._save(data);return code.match(/.{4}/g).join('-');}
}
