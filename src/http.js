import {DurableMap} from './durable-map.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {promisify} from 'node:util';
import {scrypt as scryptCb,timingSafeEqual} from 'node:crypto';
import {checkPolicyFile,validatePolicy,lintPolicy} from './policy.js';
import {AuditLog} from './audit.js';
import {ToolEngine} from './tools.js';
import {ShareStore} from './share.js';
import {InputStore} from './input.js';
import {resolveCimdClient} from './oauth-cimd.js';
import {WorkspaceStore} from './workspace-store.js';
import {handleJsonRpc,PROTOCOL,SUPPORTED_PROTOCOLS} from './mcp.js';
import {StateStore} from './state.js';
import {ACCOUNT_ERRORS,LocalAccounts} from './accounts.js';
import {atomicWrite,stateDirectory} from './paths.js';
import {diffPolicy,loosening} from './policy-diff.js';
import {createAccountWeb} from './account-web.js';
import {createDeviceFlow,DEVICE_GRANT} from './device.js';
const scrypt=promisify(scryptCb), random=n=>crypto.randomBytes(n).toString('base64url'), sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const stateDir=stateDirectory;
const publicUrl=()=>{const raw=process.env.MIZAN_PUBLIC_URL;if(!raw)return null;const u=new URL(raw);if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw new Error('MIZAN_PUBLIC_URL must be a plain origin');return u;};
const baseUrl=()=>publicUrl()?.origin;
function json(res,status,obj,headers={}){const b=JSON.stringify(obj);res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff',...headers});res.end(b);}
function html(res,status,body,headers={}){res.writeHead(status,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",...headers});res.end(body);}
class HttpError extends Error{constructor(status,code){super(code);this.status=status;}}
// Keep the socket open on an oversized body, so that the client receives the 413 instead of a reset connection.
async function readBody(req,max=1_000_000){let n=0,parts=[];for await(const b of req.iterator({destroyOnReturn:false})){n+=b.length;if(n>max)throw new HttpError(413,'body_too_large');parts.push(b);}return Buffer.concat(parts).toString('utf8');}
async function readJson(req,max){const text=await readBody(req,max);let value;try{value=JSON.parse(text);}catch{throw new HttpError(400,'invalid_json');}if(value===null||typeof value!=='object')throw new HttpError(400,'json_object_required');return value;}
const formBody=async req=>new URLSearchParams(await readBody(req));
const allowedScopes=new Set(['read:user','user:email','read:org','repo','gist']);
const isLoopbackHttp=u=>u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&!u.username&&!u.password&&!u.hash;
// AI-written (Claude): exact match, except that the port of a loopback redirect may vary (RFC 8252 section 7.3).
const redirectMatches=(registered,uri)=>{if(!uri)return false;if(registered.includes(uri))return true;
 let u;try{u=new URL(uri);}catch{return false;}if(!isLoopbackHttp(u))return false;
 return registered.some(x=>{try{const r=new URL(x);return isLoopbackHttp(r)&&r.hostname===u.hostname&&r.pathname===u.pathname&&r.search===u.search;}catch{return false;}});
};
// AI-assisted fix (Claude): behind a TLS proxy every user shares one socket address, so one person
// could exhaust the sign-in limits for all. Set only to a header the trusted proxy itself writes.
export const clientIp=req=>(process.env.MIZAN_CLIENT_IP_HEADER&&String(req.headers[process.env.MIZAN_CLIENT_IP_HEADER.toLowerCase()]||'').split(',').at(-1).trim())||req.socket.remoteAddress||'unknown';
const LC_PATH=/^\/lc\/([A-Za-z0-9_-]{32})(?:\/mcp)?$/;
const allowedRedirect=(uri,policy)=>{
 try{const u=new URL(uri);if(u.username||u.password||u.hash)return false;if(policy.oauth.redirectUris.includes(uri))return true;
 if(u.protocol==='https:'&&u.hostname==='claude.ai'&&u.pathname==='/api/mcp/auth_callback')return true;
 if(u.protocol==='https:'&&u.hostname==='claude.com'&&u.pathname==='/api/mcp/auth_callback')return true;
 if(u.protocol==='https:'&&u.hostname==='chatgpt.com'&&(u.pathname==='/connector_platform_oauth_redirect'||/^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(u.pathname)))return true;
 // AI-written (Claude): port-less loopback URIs are valid registrations (Claude Code's client document).
 if(isLoopbackHttp(u))return true;
 }catch{}return false;
};
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function safeEqual(a,b){const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y);}
async function verifyPassword(candidate,configured){if(configured.startsWith('scrypt$')){const[,salt64,digest64]=configured.split('$');if(!salt64||!digest64)return false;const salt=Buffer.from(salt64,'base64url'),expected=Buffer.from(digest64,'base64url');if(salt.length<16||expected.length!==32)return false;const actual=await scrypt(candidate,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});return timingSafeEqual(actual,expected);}return safeEqual(candidate,configured);}
function envFile(){return path.resolve(process.env.MIZAN_CONFIG||path.join(stateDir(),'config.json'));}
function defaultPolicyPath(p){return p.configFile||envFile();}
function csrfValid(req,token){return safeEqual(req.headers['x-csrf-token']||'',token);}

export async function startHttpServer(basePolicy,{host=basePolicy.admin.host,port=basePolicy.admin.port,admin=true,oauth=true,alsoLocal=false,cimdResolver=resolveCimdClient}={}){
 const state=new StateStore(), audit=new AuditLog(basePolicy.audit.file||path.join(stateDir(),'audit.jsonl'),basePolicy.audit), shares=new ShareStore(Date.now,path.join(stateDir(),'shares')), inputs=new InputStore(), workspaceStore=new WorkspaceStore(stateDir());
 const adminSessions=new DurableMap(stateDir(),'admin-sessions',s=>s.exp<Date.now()), oauthFlows=new DurableMap(stateDir(),'oauth-flows',v=>v.created<Date.now()-600_000), authCodes=new DurableMap(stateDir(),'auth-codes',v=>v.expires<Date.now());
 const attempts=new Map(), registrations=new Map(), localAttempts=new Map(), flowStarts=new Map(), mcpSessions=new Map(), mcpStreams=new Map(), engines=new Map(), engineGrants=new Map();
 // Counts per client address and forgets addresses after their window, so these maps stay small.
 const over=(map,ip,max,windowMs)=>{const now=Date.now();let bucket=map.get(ip);if(!bucket||now-bucket.start>windowMs)map.set(ip,bucket={n:0,start:now});return++bucket.n>max;};
 const forget=()=>{const now=Date.now();for(const map of [registrations,localAttempts,flowStarts])for(const[ip,b]of map)if(now-b.start>900_000)map.delete(ip);for(const[ip,a]of attempts)if(a.until<now&&now-(a.at||0)>900_000)attempts.delete(ip);};
 const adminPassword=admin?process.env.MIZAN_ADMIN_PASSWORD:'';
 // Ties a stored admin session to the current password, so changing the password still signs everyone out.
 const adminProof=id=>crypto.createHmac('sha256',adminPassword||'').update(id).digest('hex');
 if(admin&&!adminPassword)throw new Error('MIZAN_ADMIN_PASSWORD is required to start the admin UI');
 if(oauth&&basePolicy.oauth.githubClientId&&process.env.MIZAN_GITHUB_CLIENT_SECRET&&!basePolicy.oauth.allowedLogins.length&&!basePolicy.oauth.allowedEmails.length)throw new Error('GitHub OAuth requires at least one account allowlist; use allowedLogins:["*"] only as a deliberate open-access choice.');
 // AI-assisted change (Claude): a login removed from the allowlist loses its stored grants at startup.
 const allowed=basePolicy.oauth.allowedLogins;if(allowed.length&&!allowed.includes('*')){const keep=state.state.grants.filter(g=>String(g.sub).startsWith('local:')||allowed.some(x=>x.toLowerCase()===String(g.login).toLowerCase()));if(keep.length!==state.state.grants.length){state.state.grants=keep;state.save();}}
 // AI-assisted change (Claude): local account sign-in.
 const accounts=new LocalAccounts(stateDir()),localEnabled=oauth&&basePolicy.oauth.localAccounts;
 // A sign-in ends with the password it was made with, or with the personal URL it was made with.
 const sound=(grant,marks=accounts.marks())=>{if(grant.accountVersion===undefined)return true;const now=localEnabled&&marks.get(grant.login);return Boolean(now)&&now.version===grant.accountVersion&&(grant.connector===undefined||basePolicy.oauth.connectorSignIn&&now.connector===grant.connector);};
 const live=grant=>grant&&sound(grant)?grant:null;
 const issueCode=(res,record,{sub,login,accountVersion,connector})=>{const code=random(32),session=random(24);
  authCodes.set(code,{clientId:record.clientId,redirect:record.redirect,challenge:record.challenge,sub,login,session,expires:Date.now()+120_000});
  const grant=state.addGrant({access:random(32),refresh:random(48),sub,login,session,clientId:record.clientId,ttl:60});
  Object.assign(grant,{refreshExpires:Date.now()+120_000,codeHash:sha(code),accessHash:'',refreshHash:'',accountVersion,connector});state.save();
  const dest=new URL(record.redirect);dest.searchParams.set('code',code);if(record.state)dest.searchParams.set('state',record.state);
  res.writeHead(302,{location:dest.href,'cache-control':'no-store'});res.end();};
 const signInPage=(res,status,flow,record,{message='',user='',link='',headers={}}={})=>{const target=new URL(record.redirect),invites=basePolicy.oauth.signup!=='off';
  return html(res,status,`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Mizan sign in</title><style>:root{color-scheme:light dark}body{font:16px system-ui;max-width:380px;margin:10vh auto;padding:1rem}input,button{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;margin:.3rem 0}.error{border:1px solid #d33;border-radius:8px;padding:.6rem}</style><h1>Sign in to Mizan</h1><p>You are granting a client that redirects to <strong>${esc(target.host)}</strong> access to your workspace.</p>${message?`<p class="error" role="alert">${esc(message)}</p>`:''}<form method="post" action="/oauth/local"><input type="hidden" name="flow" value="${esc(flow)}"><input name="user" placeholder="Username" value="${esc(user)}" autocomplete="username" required><input name="password" type="password" placeholder="Password" autocomplete="current-password" required>${invites?'<input name="invite" placeholder="Invite code (new accounts only)" autocomplete="off">':''}<button>Continue</button></form>${link}</html>`,{'content-security-policy':`default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${target.origin}; base-uri 'none'; frame-ancestors 'none'`,...headers});};
 const browserPage=(res,address,personal,unknown,base)=>html(res,unknown?404:401,`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Mizan</title><style>:root{color-scheme:light dark}body{font:16px/1.6 system-ui;max-width:620px;margin:10vh auto;padding:1rem}code{overflow-wrap:anywhere}</style>${unknown?`<h1>This address is not valid</h1><p>It was replaced, or its account is gone. The current one is on the <a href="/account">account page</a>.</p>`:`<h1>This address works</h1><p>It is for Claude, ChatGPT and other MCP clients, not for a browser. Add it there as a custom connector:</p><p><code>${esc(address)}</code></p><p>${personal&&basePolicy.oauth.connectorSignIn?'It signs in by itself. Whoever has it can use this workspace, so keep it as secret as a password. A new one: <a href="/account">account page</a>.':'The client then opens a sign-in page here.'}</p>`}</html>`,unknown?{}:{'www-authenticate':`Bearer resource_metadata="${base}/.well-known/oauth-protected-resource${personal?new URL(address).pathname:'/mcp'}"`});
 // AI-written (Claude): end every grant and live engine of one account.
  const endSession=session=>{
   // AI-assisted fix (Claude): download links are stored on disk and must end too when no engine is running for them.
   const subs=new Set(state.state.grants.filter(g=>g.session===session).map(g=>g.sub));state.revokeSession(session);for(const[id,s]of mcpSessions)if(s.grantSession===session){closeMcpStreams(id);mcpSessions.delete(id);}for(const[k,g]of engineGrants)if(g===session)endEngine(k);for(const sub of subs)for(const kind of ['shared','grant'])shares.revokeOwner(`${sub}:${session}:${kind}`);};
  const endEngine=key=>{engines.get(key)?.dispose();engines.delete(key);engineGrants.delete(key);shares.revokeOwner(key);inputs.revokeOwner(key);};
  const revokeOwner=sub=>{for(const session of new Set(state.state.grants.filter(g=>g.sub===sub).map(g=>g.session)))endSession(session);};
  const accountWeb=createAccountWeb({accounts,workspaceStore,policy:basePolicy,audit,enabled:Boolean(localEnabled),onRevoke:revokeOwner,clientIp});
  const device=createDeviceFlow({state,accounts,audit,enabled:Boolean(localEnabled),clientIp});
  const loopback=['127.0.0.1','::1','localhost'].includes(host);const configuredPublic=publicUrl();if(!loopback&&(!configuredPublic||configuredPublic.protocol!=='https:'))throw new Error('Non-loopback HTTP requires an HTTPS MIZAN_PUBLIC_URL and a trusted TLS proxy.');
 const closeMcpStreams=id=>{const streams=mcpStreams.get(id);if(!streams)return; mcpStreams.delete(id);for(const stream of streams){clearInterval(stream.timer);try{stream.res.end();}catch{}}};
 // A transport disconnect is not an OAuth-grant revocation. Keep the grant-scoped
  // runtime alive so forms, shares, schedules, variables and audit snapshots survive
  // the client's normal DELETE/reinitialize cycle.
  const removeMcpSession=id=>{closeMcpStreams(id);mcpSessions.delete(id);state.state.mcpSessions=state.state.mcpSessions.filter(x=>x.id!==id);state.save();};
 // AI-assisted fix (Claude): removed accounts and changed passwords must also stop live engines,
 // background jobs and schedules, whichever process (admin, CLI, chat) made the change.
 const sweep=()=>{const marks=accounts.marks(),activeGrants=new Set(state.state.grants.filter(g=>(g.refreshExpires||g.expires)>Date.now()&&sound(g,marks)).map(g=>g.session));
  for(const[id,s]of mcpSessions)if(s.expires<Date.now()||!activeGrants.has(s.grantSession)){closeMcpStreams(id);mcpSessions.delete(id);state.state.mcpSessions=state.state.mcpSessions.filter(x=>x.id!==id);}
  for(const[key,gid]of engineGrants)if(!activeGrants.has(gid))endEngine(key);};
 const auditName=key=>`grant-${sha(key).slice(0,32)}.jsonl`;
 // Every sign-in has a log of its own, and the main log repeats its entries. A week after the sign-in ended it can go.
 const dropOldLogs=()=>{const dir=path.join(stateDir(),'audit'),used=new Set(state.state.grants.flatMap(g=>['shared','grant'].map(kind=>auditName(`${g.sub}:${g.session}:${kind}`))));let names=[];try{names=fs.readdirSync(dir);}catch{}
  for(const name of names){const own=/^grant-[a-f0-9]{32}\.jsonl/.exec(name)?.[0];if(own&&!used.has(own))try{const file=path.join(dir,name);if(Date.now()-fs.statSync(file).mtimeMs>7*24*3600_000)fs.unlinkSync(file);}catch{}}};
 dropOldLogs();const cleaner=setInterval(dropOldLogs,6*3600_000);cleaner.unref();
 const sweeper=setInterval(()=>{try{forget();sweep();}catch(e){console.error(`mizan: session sweep failed: ${e.message}`);}},30_000);sweeper.unref();
 const activeMcpStreams=()=>[...mcpStreams.values()].reduce((n,set)=>n+set.size,0);
 const server=http.createServer(async(req,res)=>{
  let u;try{u=new URL(req.url,'http://local.invalid');}catch{res.writeHead(400);return res.end('Bad Request');}
  // Health probes may use an internal address as Host, so this unauthenticated check comes before host validation.
  if(u.pathname==='/healthz'&&req.method==='GET')return json(res,200,{ok:true,service:'mizan-workspace-mcp',protocol:PROTOCOL});
  const localName=['127.0.0.1','localhost','[::1]'].includes((req.headers.host||'').replace(/:\d+$/,''));
  // With a tunnel, programs on this computer may still use the local address. Cloudflare never passes such a name on.
  const direct=alsoLocal&&localName,origin=direct?undefined:baseUrl(),expectedHost=direct?undefined:publicUrl()?.host,resourceBase=origin||`http://${req.headers.host}`;
  if(expectedHost&&req.headers.host!==expectedHost){res.writeHead(421);return res.end('Misdirected Request');}
  if(!expectedHost&&!localName){res.writeHead(421);return res.end('Host not allowed');}
  res.setHeader('referrer-policy',u.pathname.startsWith('/admin')?'same-origin':'no-referrer');res.setHeader('x-frame-options','DENY');
  const adminOrigin=`${req.socket.encrypted?'https':'http'}://${req.headers.host}`;
  const requireSameOrigin=()=>{const o=req.headers.origin;if(o&&o!==adminOrigin&&o!==origin)throw new Error('origin_mismatch');};
  const getAdmin=()=>{const id=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('mizan_admin='))?.slice(12);const s=id&&adminSessions.get(id);if(!s||s.exp<Date.now()||!safeEqual(s.proof||'',adminProof(id)))throw new Error('admin_login_required');return s;};
  try{
   if(u.pathname==='/'&&req.method==='GET')return html(res,200,`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mizan Workspace</title><style>:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a1220;color:#e7edf7;font:16px system-ui}main{width:min(680px,calc(100% - 40px));padding:36px 0}h1{font-size:clamp(2rem,7vw,3.5rem);margin:0}p{color:#a9b8cc;line-height:1.6}.panel{background:#131f32;border:1px solid #273851;border-radius:16px;padding:24px;margin:24px 0}a{display:inline-block;color:#48d1a0;margin:8px 18px 8px 0;text-decoration:none}a:hover{text-decoration:underline}code{color:#d7e5f7;overflow-wrap:anywhere}.muted{font-size:13px;color:#8294ad}</style><main><h1>Mizan Workspace</h1><p>Secure workspace and Model Context Protocol server.</p><section class="panel"><strong>Service</strong><p>This server is ready to connect. Choose a destination below.</p><a href="/lc">Connect an MCP client</a><a href="/account">Account</a>${adminPassword?'<a href="/admin/login">Operator sign in</a>':''}</section><p>MCP endpoint: <code>${resourceBase}/mcp</code></p><p><a href="/healthz">Service health</a></p><p class="muted">Mizan Workspace MCP</p></main></html>`);
   if(u.pathname==='/lc'&&req.method==='GET')return html(res,200,`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Mizan Local Connect</title><style>body{font:16px system-ui;background:#0b1422;color:#eaf0f8;max-width:680px;margin:12vh auto;padding:2rem}a{color:#58dfad}.box{background:#15243a;padding:1.2rem;border-radius:14px}code{word-break:break-all}</style><h1>Mizan · Local Connect</h1><p>Configure your client with the MCP URL below and sign in with username and password${basePolicy.oauth.connectorSignIn?', or with your personal /lc/&lt;key&gt; URL from the <a href="/account">account page</a>, which signs in by itself. Keep that URL as secret as a password':', or with your personal /lc/&lt;key&gt; URL from the <a href="/account">account page</a>'}.</p><div class="box"><p><b>MCP endpoint</b><br><code>${resourceBase}/mcp</code></p><p><b>OAuth metadata</b><br><a href="/.well-known/oauth-authorization-server">Authorization server discovery</a></p><p>Never paste access tokens into a URL or share a one-time authorization code.</p></div>`);
   if(await accountWeb(req,res,u,{base:resourceBase,readForm:formBody}))return;
   if(u.pathname==='/device')return await device.verify(req,res,u,resourceBase,formBody);
   if(u.pathname==='/device_authorization'&&req.method==='POST')return device.authorize(req,res,await formBody(req),resourceBase);
   if(u.pathname.startsWith('/share/')&&shares.download(req,res,u.pathname))return;
   if((u.pathname.startsWith('/ui/input/')||u.pathname.startsWith('/ui/app/'))&&await inputs.handle(req,res,u.pathname,resourceBase))return;
   const lc=LC_PATH.exec(u.pathname);
   if(u.pathname==='/mcp'||lc){
    // Somebody opened the address in a browser to see whether it works. MCP clients never ask for HTML.
    if(req.method==='GET'&&!req.headers.authorization&&/\btext\/html\b/i.test(req.headers.accept||''))return browserPage(res,resourceBase+u.pathname,lc,lc&&!(localEnabled&&accounts.userForConnector(lc[1])),resourceBase);
    // AI-written (Claude): /lc/<key> only accepts tokens of the account that owns the key.
    if(lc){const owner=localEnabled?accounts.userForConnector(lc[1]):null;if(!owner)return json(res,404,{error:'unknown_connector'});
     const bearer=/^Bearer\s+([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization||''),held=bearer&&live(state.access(bearer[1]));
     if(!held||held.sub!==`local:${owner}`)return json(res,401,{error:'invalid_token'},{'www-authenticate':`Bearer resource_metadata="${resourceBase}/.well-known/oauth-protected-resource${u.pathname}"`});}
    if(req.method==='GET'){
     const auth=/^Bearer\s+([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization||'');if(!auth)return json(res,401,{error:'invalid_token'},{'www-authenticate':`Bearer resource_metadata="${resourceBase}/.well-known/oauth-protected-resource/mcp"`});const grant=live(state.access(auth[1]));if(!grant)return json(res,401,{error:'invalid_token'},{'www-authenticate':`Bearer error="invalid_token", resource_metadata="${resourceBase}/.well-known/oauth-protected-resource/mcp"`});const id=req.headers['mcp-session-id'],session=id&&(mcpSessions.get(id)||state.mcpSession(id));if(!session||session.expires<Date.now()||session.grantSession!==grant.session||session.sub!==grant.sub)return json(res,404,{error:'invalid_or_expired_session'});if(!String(req.headers.accept||'').toLowerCase().includes('text/event-stream'))return json(res,406,{error:'event_stream_accept_required'});
     // Quick tunnels hold event streams back, so the client would wait for nothing. 405 is how MCP says "no stream here".
     if(expectedHost?.endsWith('.trycloudflare.com')){res.writeHead(405,{'allow':'POST, DELETE'});return res.end();}
     const existing=mcpStreams.get(id)||new Set();if(existing.size>=4||activeMcpStreams()>=256)return json(res,429,{error:'event_stream_capacity'});res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache, no-transform','connection':'keep-alive','x-accel-buffering':'no','mcp-session-id':id});res.write(': mizan-stream-ready\n\n');const stream={res,timer:null};stream.timer=setInterval(()=>{const current=state.mcpSession(id),active=current&&current.expires>Date.now()&&state.state.grants.some(g=>g.session===current.grantSession&&(g.refreshExpires||g.expires)>Date.now());if(!active)return closeMcpStreams(id);if(!res.destroyed)try{res.write(': keepalive\n\n');}catch{}},20_000);stream.timer.unref?.();existing.add(stream);mcpStreams.set(id,existing);res.on('close',()=>{clearInterval(stream.timer);const set=mcpStreams.get(id);set?.delete(stream);if(set&&!set.size)mcpStreams.delete(id);});return;
    }
    if(req.method==='DELETE'){
     const auth=/^Bearer\s+([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization||'');if(!auth)return json(res,401,{error:'invalid_token'},{'www-authenticate':`Bearer resource_metadata="${resourceBase}/.well-known/oauth-protected-resource/mcp"`});const grant=live(state.access(auth[1]));if(!grant)return json(res,401,{error:'invalid_token'},{'www-authenticate':`Bearer error="invalid_token", resource_metadata="${resourceBase}/.well-known/oauth-protected-resource/mcp"`});const id=req.headers['mcp-session-id'],session=id&&(mcpSessions.get(id)||state.mcpSession(id));if(!session||session.expires<Date.now()||session.grantSession!==grant.session||session.sub!==grant.sub)return json(res,404,{error:'invalid_or_expired_session'});removeMcpSession(id);res.writeHead(204);return res.end();
    }
    if(req.method!=='POST'){res.writeHead(405,{'allow':'POST, GET, DELETE','content-type':'text/plain'});return res.end('MCP endpoint supports POST, GET event stream, and DELETE session');}
    const auth=/^Bearer\s+([A-Za-z0-9_-]+)$/i.exec(req.headers.authorization||'');if(!auth)return json(res,401,{error:'invalid_token'},{'www-authenticate':`Bearer resource_metadata="${resourceBase}/.well-known/oauth-protected-resource/mcp"`});
    const grant=live(state.access(auth[1]));if(!grant)return json(res,401,{error:'invalid_token'},{'www-authenticate':`Bearer error="invalid_token", resource_metadata="${resourceBase}/.well-known/oauth-protected-resource/mcp"`});sweep();
    const protocolHeader=req.headers['mcp-protocol-version'];if(protocolHeader&&!SUPPORTED_PROTOCOLS.has(protocolHeader))return json(res,400,{error:'unsupported_protocol_version'});
    let body;try{body=await readJson(req,1_000_000);}catch(e){if(!(e instanceof HttpError)||e.status!==400)throw e;return json(res,400,{jsonrpc:'2.0',id:null,error:{code:e.message==='invalid_json'?-32700:-32600,message:e.message==='invalid_json'?'Parse error':'Invalid Request'}});}const negotiated=body?.method==='initialize'&&SUPPORTED_PROTOCOLS.has(body?.params?.protocolVersion)?body.params.protocolVersion:(protocolHeader||PROTOCOL);let sessionId=req.headers['mcp-session-id'];let session;
    if(sessionId){session=mcpSessions.get(sessionId)||state.mcpSession(sessionId);if(!session||session.expires<Date.now()||session.grantSession!==grant.session||Boolean(session.lc)!==Boolean(lc))return json(res,404,{error:'invalid_or_expired_session'});if(protocolHeader&&session.protocol!==protocolHeader)return json(res,400,{error:'protocol_version_mismatch'});mcpSessions.set(sessionId,session);}
    else if(body?.method==='initialize'){sessionId=random(24);session={sub:grant.sub,login:grant.login,grantSession:grant.session,protocol:negotiated,lc:Boolean(lc),expires:Date.now()+basePolicy.session.ttlSeconds*1000};mcpSessions.set(sessionId,session);state.addMcpSession({id:sessionId,...session});res.setHeader('Mcp-Session-Id',sessionId);res.setHeader('Mcp-Protocol-Version',negotiated);}
    else { // compatibility fallback for clients that omit MCP session headers
session={sub:grant.sub,login:grant.login,grantSession:grant.session,protocol:negotiated,expires:Date.now()+basePolicy.session.ttlSeconds*1000};
    }
    // When the workspace is shared, live state is too: some clients open a new MCP session per tool call.
    // A workspace belongs to the authenticated account, not to a short-lived
    // OAuth grant or MCP transport session. Keep runtime engines session-scoped,
    // but always resolve the account's files to the same workspace.
    // Scope runtime state to the authenticated grant, not its replaceable MCP transport ID.
     const fallback=!basePolicy.session.isolateWorkspaces||lc?'shared':'grant',identity=session.sub,engineIdentity=`${session.sub}:${session.grantSession}:${fallback}`;
    // With isolateWorkspaces:false every signed-in account works directly in the configured folders.
    const isolated=basePolicy.session.isolateWorkspaces,workspace=isolated?workspaceStore.open(identity,session.sub):null,policy=isolated?{...basePolicy,roots:[workspace.root]}:basePolicy;
    let engine=engines.get(engineIdentity);if(engine){Object.assign(engine,{policy,session:sessionId||session.grantSession,shareBaseUrl:resourceBase,inputBaseUrl:resourceBase});engine.refreshPreferences();}else{const perAudit=new AuditLog(path.join(stateDir(),'audit',auditName(engineIdentity)),basePolicy.audit);const scopedAudit={write:event=>{perAudit.write(event);audit.write({...event,scope:sha(engineIdentity).slice(0,12)});},checkpoint:()=>perAudit.checkpoint(),export:limit=>perAudit.export(limit),tail:count=>perAudit.tail(count),get file(){return perAudit.file;}/* AI-assisted fix (Claude): audit_export tail, summary and verify need these */};engine=new ToolEngine(policy,scopedAudit,{owner:session.sub,session:sessionId||session.grantSession,guardSession:session.grantSession,shareOwner:engineIdentity,shares,shareBaseUrl:resourceBase,inputs,inputOwner:engineIdentity,inputBaseUrl:resourceBase,workspaceStore:isolated?workspaceStore:null,workspaceIdentity:identity,workspaceId:workspace?.id??null});engines.set(engineIdentity,engine);engineGrants.set(engineIdentity,session.grantSession);}
    const result=await handleJsonRpc(engine,body);if(result===null){res.writeHead(202);return res.end();}const responseHeaders={'mcp-protocol-version':session.protocol||negotiated};if(sessionId)responseHeaders['mcp-session-id']=sessionId;return json(res,200,result,responseHeaders);
   }
   if(u.pathname==='/oauth/authorize'){
    const githubReady=Boolean(basePolicy.oauth.githubClientId&&process.env.MIZAN_GITHUB_CLIENT_SECRET&&origin);
    if(!oauth||(!githubReady&&!localEnabled))return json(res,503,{error:'github_oauth_requires_credentials_and_MIZAN_PUBLIC_URL'});
    if(over(flowStarts,clientIp(req),60,600_000))return json(res,429,{error:'too_many_sign_ins_started_wait_ten_minutes'});oauthFlows.prune();authCodes.prune();while(oauthFlows.size>=1000)oauthFlows.dropOldest();
    const q=u.searchParams,clientId=q.get('client_id'),redirect=q.get('redirect_uri'),challenge=q.get('code_challenge');let client=state.client(clientId);
    if(!client&&clientId)try{client=await cimdResolver(clientId,uri=>allowedRedirect(uri,basePolicy));}catch(e){return json(res,400,{error:'invalid_client',error_description:String(e.message).slice(0,200)});}
    if(!client||!redirectMatches(client.redirect_uris,redirect)||!allowedRedirect(redirect,basePolicy)||q.get('response_type')!=='code'||q.get('code_challenge_method')!=='S256'||!challenge||!/^[A-Za-z0-9_-]{43}$/.test(challenge))return json(res,400,{error:'invalid_request'});
    // AI-written (Claude): an RFC 8707 resource naming a /lc URL restricts sign-in to that account. The key in it is
    // 192 random bits and only its owner can see it, so it also signs in, unless the policy asks for the password.
    let lcMatch=null;try{lcMatch=LC_PATH.exec(new URL(q.get('resource')||'').pathname);}catch{}
    const owner=lcMatch&&localEnabled?accounts.userForConnector(lcMatch[1]):null;
    if(lcMatch&&!owner)return json(res,400,{error:'invalid_target'});
    if(owner&&basePolicy.oauth.connectorSignIn){audit.write({type:'connector_sign_in',account_hash:sha(`local:${owner}`).slice(0,12)});return issueCode(res,{clientId:client.id,redirect,challenge,state:q.get('state')||''},{sub:`local:${owner}`,login:owner,accountVersion:accounts.version(owner),connector:accounts.connectorMark(owner)});}
    const flow=random(24),cookie=random(24);oauthFlows.set(flow,{clientId:client.id,redirect,challenge,state:q.get('state')||'',cookie,created:Date.now(),scope:q.get('scope')||'',owner});
    if(localEnabled){const record=oauthFlows.get(flow);record.local=true;oauthFlows.save();
     const github=githubReady&&!owner?new URL(u.pathname+u.search,resourceBase):null;if(github)github.searchParams.set('provider','github');
     if(!githubReady||owner||q.get('provider')!=='github'){const link=github?`<p><a href="${github.pathname}${github.search.replace(/&/g,'&amp;').replace(/"/g,'&quot;')}">Sign in with GitHub instead</a></p>`:'';
      return signInPage(res,200,flow,record,{link,headers:{'set-cookie':`mizan_local=${cookie}; HttpOnly; SameSite=Lax; Path=/oauth/local; Max-Age=600${origin?.startsWith('https:')?'; Secure':''}`}});}
     record.local=false;oauthFlows.save();} // AI-assisted fix (Claude): a password flow cannot be finished through GitHub.
    const cb=new URL('/oauth/github/callback',origin);
    const scopes=[...new Set(basePolicy.oauth.githubScopes)];if(scopes.some(x=>!allowedScopes.has(x)))return json(res,400,{error:'scope_not_permitted'});
    const gh=new URL('https://github.com/login/oauth/authorize');gh.searchParams.set('client_id',basePolicy.oauth.githubClientId);gh.searchParams.set('redirect_uri',cb.href);gh.searchParams.set('scope',scopes.join(' '));gh.searchParams.set('state',flow);
    res.writeHead(302,{location:gh.href,'set-cookie':`mizan_oauth=${cookie}; HttpOnly; SameSite=Lax; Path=/oauth/github/callback; Max-Age=600${origin?.startsWith('https:')?'; Secure':''}`,'cache-control':'no-store'});return res.end();
   }
   if(u.pathname==='/oauth/local'&&req.method==='POST'){
    if(!localEnabled)return json(res,404,{error:'not_found'});
    const b=await formBody(req),flow=b.get('flow'),record=oauthFlows.get(flow),cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('mizan_local='))?.slice(12);
    if(!record?.local||record.created<Date.now()-600_000||!safeEqual(cookie||'',record.cookie))return json(res,400,{error:'invalid_oauth_state'});
    if(req.headers.origin&&req.headers.origin!=='null'&&req.headers.origin!==new URL(resourceBase).origin)return json(res,403,{error:'origin_mismatch'});
    const user=String(b.get('user')||'').trim().toLowerCase(),password=b.get('password')||'',invite=(b.get('invite')||'').trim(),again=(status,message)=>signInPage(res,status,flow,record,{message,user}),wrong='Wrong username or password. After 8 wrong tries the account is locked for ten minutes.';
    if(over(localAttempts,clientIp(req),30,600_000))return again(429,'Too many attempts. Wait ten minutes.');
    if(record.owner&&(user!==record.owner||invite))return again(401,wrong);
    if(invite&&basePolicy.oauth.signup==='off')return again(403,'This server does not accept new accounts.');
    if(invite){try{await accounts.create(user,password,{invite});audit.write({type:'local_account_created'});}catch(e){if(!ACCOUNT_ERRORS[e.message])throw e;return again(400,ACCOUNT_ERRORS[e.message]);}}
    else if(!await accounts.verify(user,password))return again(401,wrong);
    if(!oauthFlows.delete(flow))return json(res,400,{error:'invalid_oauth_state'});
    const accountVersion=accounts.version(user);if(!accountVersion)return json(res,401,{error:'account_removed'});
    issueCode(res,record,{sub:`local:${user}`,login:user,accountVersion});return;
   }
   if(u.pathname==='/oauth/github/callback'){
    const flow=u.searchParams.get('state'),record=oauthFlows.get(flow),cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('mizan_oauth='))?.slice(12);if(!record||record.local||record.created<Date.now()-600_000||!safeEqual(cookie||'',record.cookie)||u.searchParams.get('state')!==flow||!u.searchParams.get('code'))return json(res,400,{error:'invalid_oauth_state'});oauthFlows.delete(flow);
    const callback=new URL('/oauth/github/callback',origin).href;
    const tokenRes=await fetch('https://github.com/login/oauth/access_token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10_000),headers:{accept:'application/json','content-type':'application/json','user-agent':'mizan-workspace-mcp'},body:JSON.stringify({client_id:basePolicy.oauth.githubClientId,client_secret:process.env.MIZAN_GITHUB_CLIENT_SECRET,code:u.searchParams.get('code'),redirect_uri:callback})});const tok=await tokenRes.json();if(!tokenRes.ok||!tok.access_token)return json(res,502,{error:'github_exchange_failed'});
    const userRes=await fetch('https://api.github.com/user',{redirect:'error',signal:AbortSignal.timeout(10_000),headers:{accept:'application/vnd.github+json',authorization:`Bearer ${tok.access_token}`,'x-github-api-version':'2022-11-28','user-agent':'mizan-workspace-mcp'}});if(!userRes.ok)return json(res,502,{error:'github_identity_failed'});const user=await userRes.json();let emails=[];
    if(basePolicy.oauth.allowedEmails.length||basePolicy.oauth.requireVerifiedEmail){if(!basePolicy.oauth.githubScopes.includes('user:email'))return json(res,403,{error:'email_allowlist_requires_user_email_scope'});const er=await fetch('https://api.github.com/user/emails',{redirect:'error',signal:AbortSignal.timeout(10_000),headers:{accept:'application/vnd.github+json',authorization:`Bearer ${tok.access_token}`,'x-github-api-version':'2022-11-28','user-agent':'mizan-workspace-mcp'}});if(!er.ok)return json(res,502,{error:'github_email_lookup_failed'});emails=await er.json();}
    const login=String(user.login||'');const verified=emails.filter(e=>e.verified===true).map(e=>String(e.email).toLowerCase());const loginAllowed=!basePolicy.oauth.allowedLogins.length||basePolicy.oauth.allowedLogins.includes('*')||basePolicy.oauth.allowedLogins.some(x=>x.toLowerCase()===login.toLowerCase());const emailAllowed=!basePolicy.oauth.allowedEmails.length||basePolicy.oauth.allowedEmails.some(x=>verified.includes(x.toLowerCase()));if(!login||!loginAllowed||!emailAllowed||(basePolicy.oauth.requireVerifiedEmail&&!verified.length))return json(res,403,{error:'github_account_not_allowed'});
    issueCode(res,record,{sub:`github:${login.toLowerCase()}`,login});return;
   }
   if(u.pathname==='/register'&&req.method==='POST'){
    if(!oauth)return json(res,404,{error:'not_found'});if(over(registrations,clientIp(req),20,900_000))return json(res,429,{error:'registration_rate_limited'});
    const b=await readJson(req,32_000);const deviceOnly=localEnabled&&b.redirect_uris===undefined&&Array.isArray(b.grant_types)&&b.grant_types.includes(DEVICE_GRANT);if(deviceOnly)b.redirect_uris=[];if(!Array.isArray(b.redirect_uris)||(!deviceOnly&&!b.redirect_uris.length)||b.redirect_uris.length>10||b.redirect_uris.some(x=>typeof x!=='string'||x.length>2048||!allowedRedirect(x,basePolicy)))return json(res,400,{error:'invalid_redirect_uri'});if(b.token_endpoint_auth_method&&b.token_endpoint_auth_method!=='none')return json(res,400,{error:'unsupported_client_auth'});
    const id=random(24);if(!state.addClient({id,redirect_uris:[...new Set(b.redirect_uris)],name:String(b.client_name||'MCP client').slice(0,120),created:Date.now()}))return json(res,503,{error:'client_registration_capacity'});return json(res,201,{client_id:id,client_name:String(b.client_name||'MCP client').slice(0,120),redirect_uris:b.redirect_uris,token_endpoint_auth_method:'none',grant_types:deviceOnly?[DEVICE_GRANT,'refresh_token']:['authorization_code','refresh_token'],response_types:['code'],scope:'mcp'});
   }
   if(u.pathname==='/token'&&req.method==='POST'){
    const b=await formBody(req);
    if(b.get('grant_type')===DEVICE_GRANT)return device.token(res,b);
    if(b.get('grant_type')==='authorization_code'){
     const code=b.get('code'),rec=authCodes.get(code);
     // A code that comes back later was taken from somewhere: the sign-in it gave ends. At once it is a client that tries again.
     if(!rec&&code){const used=state.state.grants.find(x=>x.usedCode===sha(code)&&x.clientId===b.get('client_id'));if(used&&Date.now()-used.usedAt>30_000){endSession(used.session);audit.write({type:'oauth_code_reused'});}}
     if(!rec||rec.expires<Date.now()||rec.clientId!==b.get('client_id')||rec.redirect!==b.get('redirect_uri'))return json(res,400,{error:'invalid_grant'});const verifier=b.get('code_verifier')||'';if(verifier.length<43||verifier.length>128)return json(res,400,{error:'invalid_grant'});const actual=crypto.createHash('sha256').update(verifier).digest('base64url');if(!safeEqual(actual,rec.challenge))return json(res,400,{error:'invalid_grant'});authCodes.delete(code);const g=state.state.grants.find(x=>x.codeHash===sha(code)&&x.clientId===b.get('client_id'));if(!g)return json(res,400,{error:'invalid_grant'});g.accessHash=sha(random(1)); // remove provisional; issue fresh independent bearer values below
     const access=random(32),refresh=random(48);g.accessHash=sha(access);g.refreshHash=sha(refresh);g.codeHash=undefined;g.usedCode=sha(code);g.usedAt=Date.now();g.expires=Date.now()+3600_000;g.refreshExpires=Date.now()+30*24*60*60*1000;g.created=Date.now();state.save();return json(res,200,{access_token:access,token_type:'Bearer',expires_in:3600,refresh_token:refresh,scope:'mcp'});
    }
    if(b.get('grant_type')==='refresh_token'){
     const old=b.get('refresh_token')||'',g=state.refresh(old),retired=g?null:state.retired(old),replaced=retired?.grant;
     // Check every retained generation, not just the immediately previous token.
     if(replaced&&replaced.clientId===b.get('client_id')&&Date.now()-retired.replacedAt>60_000){endSession(replaced.session);audit.write({type:'oauth_refresh_reused'});}
     if(!g||g.clientId!==b.get('client_id')||!live(g)||(g.accountVersion===undefined&&g.sub!==`github:${String(g.login).toLowerCase()}`))return json(res,400,{error:'invalid_grant'});const access=random(32),refresh=random(48);state.rotate(g,{access,refresh});return json(res,200,{access_token:access,token_type:'Bearer',expires_in:3600,refresh_token:refresh,scope:'mcp'});
    }
    return json(res,400,{error:'unsupported_grant_type'});
   }
   if(u.pathname==='/revoke'&&req.method==='POST'){const b=await formBody(req),token=b.get('token')||'',clientId=b.get('client_id');const fingerprint=sha(token),grant=state.state.grants.find(g=>(g.accessHash===fingerprint||g.refreshHash===fingerprint)&&g.clientId===clientId);if(grant)endSession(grant.session);return json(res,200,{});}
   if(['/.well-known/oauth-authorization-server','/.well-known/oauth-authorization-server/mcp','/.well-known/openid-configuration'].includes(u.pathname))return json(res,200,{issuer:resourceBase,authorization_endpoint:`${resourceBase}/oauth/authorize`,token_endpoint:`${resourceBase}/token`,revocation_endpoint:`${resourceBase}/revoke`,registration_endpoint:`${resourceBase}/register`,response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token',...(localEnabled?[DEVICE_GRANT]:[])],...(localEnabled?{device_authorization_endpoint:`${resourceBase}/device_authorization`}:{}),code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none'],client_id_metadata_document_supported:true,scopes_supported:['mcp','offline_access']});
   // AI-written (Claude): clients probe the root document and the path-suffixed one (RFC 9728).
   if(u.pathname==='/.well-known/oauth-protected-resource'||u.pathname.startsWith('/.well-known/oauth-protected-resource/')){
    const suffix=u.pathname.slice('/.well-known/oauth-protected-resource'.length)||'/mcp',own=LC_PATH.exec(suffix);
    if(suffix!=='/mcp'&&!(own&&localEnabled&&accounts.userForConnector(own[1])))return json(res,404,{error:'not_found'});
    return json(res,200,{resource:resourceBase+suffix,authorization_servers:[resourceBase],bearer_methods_supported:['header']});
   }
   if((u.pathname==='/admin'||u.pathname.startsWith('/admin/'))&&!adminPassword)return html(res,404,'<!doctype html><title>Mizan</title><p>The operator console is off. Set MIZAN_ADMIN_PASSWORD and restart to use it.</p>');
   if(u.pathname==='/admin/login'&&req.method==='GET')return html(res,200,`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Mizan Admin · Sign in</title><style>body{font:16px system-ui;background:#101827;color:#e7edf7;max-width:480px;margin:12vh auto;padding:2rem}input,button{font:inherit;padding:.7rem;margin:.4rem 0;width:100%;box-sizing:border-box}button{background:#48d1a0;border:0;font-weight:700}small{color:#abc}</style><h1>Mizan Admin</h1><p>Local operator console. Do not expose without TLS and an upstream access gate.</p><form method="post"><label>Password<br><input name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button></form>`);
   if(u.pathname==='/admin/login'&&req.method==='POST'){
    const ip=clientIp(req),a=attempts.get(ip)||{n:0,until:0};if(a.until>Date.now())return html(res,429,'Too many attempts; wait and retry.');const b=await formBody(req),password=b.get('password')||'';if(!adminPassword||!await verifyPassword(password,adminPassword)){a.n++;a.at=Date.now();if(a.n>=5){a.n=0;a.until=Date.now()+60_000;}attempts.set(ip,a);return html(res,401,'<h1>Sign-in failed</h1><a href="/admin/login">Try again</a>');}attempts.delete(ip);const sid=random(32),csrf=random(24);adminSessions.prune();adminSessions.set(sid,{csrf,proof:adminProof(sid),exp:Date.now()+8*60*60*1000});res.writeHead(303,{location:'/admin', 'set-cookie':`mizan_admin=${sid}; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=28800${origin?.startsWith('https:')?'; Secure':''}`});return res.end();
   }
   if(u.pathname==='/admin/logout'&&req.method==='POST'){const s=getAdmin();requireSameOrigin();const logoutBody=await formBody(req);if(!csrfValid(req,s.csrf)&&!safeEqual(logoutBody.get('csrf')||'',s.csrf))return json(res,403,{error:'csrf'});const sid=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('mizan_admin='))?.slice(12);adminSessions.delete(sid);res.writeHead(303,{location:'/admin/login','set-cookie':'mizan_admin=; HttpOnly; SameSite=Strict; Path=/admin; Max-Age=0'});return res.end();}
   if(u.pathname==='/admin'||u.pathname.startsWith('/admin/api/')){
    const sess=getAdmin();if(req.method==='POST'||req.method==='PUT'||req.method==='DELETE'){requireSameOrigin();if(!csrfValid(req,sess.csrf))return json(res,403,{error:'csrf'});}
    // AI-written (Claude): preview, conflict detection and explicit confirmation for weaker policies.
    const policyFile=()=>{const target=defaultPolicyPath(basePolicy);try{const st=fs.lstatSync(target);if(!st.isFile()||st.nlink!==1)throw new Error('policy_file_unsafe');const data=fs.readFileSync(target);return{target,data,version:sha(data.toString('utf8'))};}catch(e){if(e.code!=='ENOENT')throw e;return{target,data:null,version:'none'};}};
    const review=(file,raw)=>{const next=checkPolicyFile(raw,file.target);let before=basePolicy,old={};if(file.data){try{old=JSON.parse(file.data.toString('utf8'));before=validatePolicy(old);}catch{}}return{next,changes:diffPolicy(old,raw),loosens:loosening(before,next)};};
    if(u.pathname==='/admin/api/policy'&&req.method==='GET'){const file=policyFile();const policy=file.data?JSON.parse(file.data.toString('utf8')):{profile:basePolicy.profile,roots:basePolicy.roots};return json(res,200,{policy,version:file.version,lint:lintPolicy(basePolicy)});}
    if(u.pathname==='/admin/api/policy/preview'&&req.method==='POST'){
     try{const{next,changes,loosens}=review(policyFile(),JSON.parse(await readBody(req,200_000)));return json(res,200,{changes,loosens,lint:lintPolicy(next)});}catch(e){return json(res,422,{error:e.message});}
    }
    if(u.pathname==='/admin/api/policy'&&req.method==='PUT'){
     if(basePolicy.admin.lockPolicy)return json(res,423,{error:'policy_locked_use_terminal'});
     let raw;try{raw=JSON.parse(await readBody(req,200_000));}catch(e){return json(res,400,{error:e.message});}
     const file=policyFile();if(req.headers['x-policy-version']&&req.headers['x-policy-version']!==file.version)return json(res,409,{error:'policy_changed_reload_first'});
     let checked;try{checked=review(file,raw);}catch(e){return json(res,422,{error:e.message});}
     if(checked.loosens.length&&req.headers['x-confirm-loosen']!=='yes')return json(res,409,{error:'confirmation_required',loosens:checked.loosens});
     fs.mkdirSync(path.dirname(file.target),{recursive:true,mode:0o700});if(file.data)atomicWrite(`${file.target}.bak-${Date.now()}`,file.data,{overwrite:false});
     const text=JSON.stringify(raw,null,2)+'\n';atomicWrite(file.target,Buffer.from(text),{overwrite:!!file.data});audit.write({type:'admin_policy_saved',changed_keys:Object.keys(raw),loosened:checked.loosens.length});return json(res,200,{ok:true,restart_required:true,version:sha(text),lint:lintPolicy(checked.next)});
    }
    if(u.pathname==='/admin/api/audit'&&req.method==='GET')return json(res,200,{file:audit.file,lines:audit.tail(300)});
    if(u.pathname==='/admin/api/grants'&&req.method==='GET')return json(res,200,{grants:state.state.grants.filter(g=>(g.refreshExpires||g.expires)>Date.now()).map(g=>({login:g.login,session:g.session,created:new Date(g.created).toISOString(),expires:new Date(g.expires).toISOString()}))});
    if(u.pathname==='/admin/api/grants'&&req.method==='DELETE'){const body=await readJson(req,10_000);if(typeof body.session!=='string')return json(res,400,{error:'session_required'});endSession(body.session);audit.write({type:'admin_grant_revoked',session_hash:sha(body.session).slice(0,12)});return json(res,200,{ok:true});}
    // AI-written (Claude): local account management in the operator console.
    if(u.pathname==='/admin/api/accounts'&&req.method==='GET'){return json(res,200,{enabled:Boolean(localEnabled),accounts:accounts.list().map(a=>({...a,url:`${resourceBase}/lc/${accounts.connector(a.user)}`}))});}
    if(u.pathname==='/admin/api/accounts'&&req.method==='POST'){
     const body=await readJson(req,10_000);
     if(!localEnabled)return json(res,409,{error:'local_accounts_disabled'});
     try{let result={ok:true};
      if(body?.action==='invite')result={invite:accounts.invite()};
      else if(body?.action==='rotate')accounts.rotateConnector(body.user);
      else if(body?.action==='unlock')accounts.unlock(body.user);
      else if(body?.action==='reset')result={password:await accounts.resetPassword(body.user)};
      else if(body?.action==='remove'){accounts.remove(body.user);revokeOwner(`local:${String(body.user).trim().toLowerCase()}`);} // AI-written fix (Claude): end its sign-ins at once
      else return json(res,400,{error:'unknown_action'});
      audit.write({type:'admin_account_action',action:body.action});return json(res,200,result);
     }catch(e){return json(res,400,{error:e.message});}
    }
    if(u.pathname==='/admin'&&req.method==='GET')return html(res,200,adminPage(sess.csrf,basePolicy.oauth.connectorSignIn));
    return json(res,404,{error:'not_found'});
   }
   return json(res,404,{error:'not_found'});
  }catch(e){if(e.message==='admin_login_required')return res.writeHead(303,{location:'/admin/login'}),res.end();if(e.message==='origin_mismatch')return json(res,403,{error:'origin_mismatch'});if(e instanceof HttpError)return json(res,e.status,{error:e.message},{connection:'close'});console.error(`mizan: ${req.method} ${u.pathname.replace(/^\/lc\/[^/]+/,'/lc/...')} failed: ${e.stack||e.message}`);if(res.headersSent)return res.end();return json(res,500,{error:'internal_error'});}
 });
 server.headersTimeout=10_000;server.requestTimeout=30_000;server.maxHeadersCount=100;
 server.on('close',()=>{clearInterval(sweeper);clearInterval(cleaner);for(const engine of engines.values())engine.dispose();});
 server.listen(port,host);
 // Startup summary: an empty or misplaced state directory is otherwise invisible, because /healthz still passes.
 const summary=()=>{const now=Date.now();return{stateDir:stateDir(),accounts:accounts.list().length,grants:state.state.grants.filter(g=>(g.refreshExpires||g.expires)>now).length};};
 // Open event streams and long polls would otherwise keep server.close() waiting until the host kills the process.
 const close=()=>new Promise(resolve=>{server.close(resolve);for(const id of [...mcpStreams.keys()])closeMcpStreams(id);setTimeout(()=>server.closeAllConnections(),1000).unref();});
 return{server,state,audit,summary,close};
}
function adminPage(csrf,signsIn){return`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Mizan operator console</title><style>
:root{color-scheme:dark;--bg:#0a1220;--panel:#131f32;--ink:#e7edf7;--muted:#9aabc2;--line:#273851;--mint:#48d1a0;--amber:#ffcf70}*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 80% 0,#17304a,var(--bg) 50%);font:15px system-ui;color:var(--ink)}main{max-width:1120px;margin:auto;padding:36px 20px}h1{font-size:32px;margin:0}.sub{color:var(--muted);margin:.5rem 0 1.8rem}.bar{display:flex;gap:10px;align-items:center;justify-content:space-between}.grid{display:grid;grid-template-columns:1.2fr .8fr;gap:16px}.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:18px;margin:14px 0;box-shadow:0 12px 35px #0003}h2{font-size:18px;margin:0 0 12px}.pill{display:inline-block;border:1px solid #31506a;border-radius:999px;padding:4px 10px;color:var(--mint);font-size:12px}textarea{width:100%;min-height:420px;background:#080e18;color:#dbe8fa;border:1px solid var(--line);border-radius:10px;padding:14px;font:13px ui-monospace,monospace;line-height:1.5}button{cursor:pointer;border:0;border-radius:9px;padding:10px 14px;background:var(--mint);color:#041a14;font-weight:750}button.secondary{background:#263750;color:var(--ink)}pre{white-space:pre-wrap;word-break:break-word;max-height:340px;overflow:auto;color:#bfd0e5}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:8px;border-bottom:1px solid var(--line)}.warn{color:var(--amber)}.status{min-height:24px;color:var(--mint)}@media(max-width:760px){.grid{grid-template-columns:1fr}}
</style></head><body><main><div class="bar"><div><h1>Mizan <span class="pill">OPERATOR</span></h1><p class="sub">Local-first control room · policy edits require process restart</p></div><form method="post" action="/admin/logout"><input type="hidden" name="csrf" value="${csrf}"><button class="secondary">Sign out</button></form></div><div class="grid"><section><div class="card"><h2>Shell URL schemes</h2><p class="sub">Comma separated, for example https://, http://. *:// allows all; empty cuts the shell’s network. This checks command text, it is not a firewall.</p><input id="schemes" placeholder="https://"><button id="apply-schemes" type="button">Put into policy</button><h2>Policy editor</h2><p class="sub">Strict mode starts read-only, shell/network disabled. Keep the allowlists narrow. Unknown keys are rejected.</p><textarea id="policy" spellcheck="false"></textarea><p><button id="save">Validate & save</button> <span class="status" id="msg"></span></p><pre id="lint"></pre></div><div class="card"><h2>Audit tail</h2><pre id="audit">Loading…</pre></div></section><aside><div class="card"><h2>Local accounts</h2><p class="sub">Each account has a personal MCP URL. ${signsIn?'It signs in by itself, so treat it like a password.':'Signing in with that account is still required.'}</p><div id="accounts"></div><p><button id="invite">New invite code</button></p><p class="status" id="acct"></p></div><div class="card"><h2>OAuth grants</h2><p class="sub">Each account has one workspace, shared by all its conversations.</p><div id="grants"></div></div><div class="card"><h2>Operational notes</h2><ul><li>Loopback admin bind by default</li><li>Policy changes take effect after restart</li><li>GitHub grants request only configured scopes</li><li>Revoke token grants here; also revoke the OAuth app grant in GitHub if needed</li></ul></div></aside></div></main><script>
const csrf=${JSON.stringify(csrf)};let policyVersion='';async function api(url,opts={}){const headers={'content-type':'application/json',...(opts.headers||{})};if(opts.method&&opts.method!=='GET')headers['x-csrf-token']=csrf;const r=await fetch(url,{...opts,headers});const j=await r.json();if(!r.ok)throw Error(j.error||r.statusText);return j}async function load(){try{const p=await api('/admin/api/policy');document.querySelector('#policy').value=JSON.stringify(p.policy,null,2);document.querySelector('#schemes').value=(p.policy.shell?.allowSchemes??[]).join(', ');policyVersion=p.version;document.querySelector('#lint').textContent=JSON.stringify(p.lint,null,2);const a=await api('/admin/api/audit');document.querySelector('#audit').textContent=a.lines.map(x=>{try{return JSON.stringify(JSON.parse(x),null,0)}catch{return x}}).join('\\n')||'(empty)';const g=await api('/admin/api/grants');document.querySelector('#grants').innerHTML=g.grants.length?'<table><tr><th>Account</th><th>Expiry</th><th></th></tr>'+g.grants.map(x=>'<tr><td>'+esc(x.login)+'</td><td>'+esc(x.expires)+'</td><td><button class="secondary" data-session="'+esc(x.session)+'">Revoke</button></td></tr>').join('')+'</table>':'No active grants';document.querySelectorAll('[data-session]').forEach(b=>b.onclick=async()=>{if(confirm('Revoke this OAuth grant?')){await api('/admin/api/grants',{method:'DELETE',body:JSON.stringify({session:b.dataset.session})});load()}})}catch(e){document.querySelector('#msg').textContent=e.message}}function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}const post=body=>api('/admin/api/accounts',{method:'POST',body:JSON.stringify(body)});
function el(tag,text){const e=document.createElement(tag);if(text)e.textContent=text;return e}
async function loadAccounts(){const box=document.querySelector('#accounts'),note=document.querySelector('#acct');try{const d=await api('/admin/api/accounts');box.textContent='';document.querySelector('#invite').disabled=!d.enabled;if(!d.enabled){box.textContent='Disabled. Set oauth.localAccounts to true and restart.';return}if(!d.accounts.length)box.textContent='No accounts yet.';for(const a of d.accounts){const row=el('div'),url=el('input'),copy=el('button','Copy URL'),rotate=el('button','New URL'),remove=el('button','Remove');url.readOnly=true;url.value=a.url;url.style.width='100%';copy.onclick=()=>navigator.clipboard.writeText(a.url).then(()=>note.textContent='Copied.',()=>{url.select();note.textContent='Select and copy manually.'});rotate.className=remove.className='secondary';rotate.onclick=async()=>{if(confirm('Replace the URL of '+a.user+'? The old URL stops working, and the sign-ins made with it end.')){await post({action:'rotate',user:a.user});loadAccounts()}};remove.onclick=async()=>{if(confirm('Remove '+a.user+' and end its access?')){try{await post({action:'remove',user:a.user});await loadAccounts();note.textContent='Removed '+a.user+'.'}catch(e){note.textContent='Not removed: '+e.message}}};const unlock=el('button','Unlock'),reset=el('button','Reset password');unlock.className=reset.className='secondary';unlock.onclick=async()=>{await post({action:'unlock',user:a.user});note.textContent='Unlocked.'};reset.onclick=async()=>{if(confirm('Set a new password for '+a.user+'? Open sessions end, and the URL is replaced.')){const r=await post({action:'reset',user:a.user});note.textContent='New password (shown once): '+r.password}};row.append(el('strong',a.user),url,copy,' ',rotate,' ',reset,' ',unlock,' ',remove);box.append(row)}}catch(e){note.textContent=e.message}}
document.querySelector('#invite').onclick=async()=>{try{const r=await post({action:'invite'});document.querySelector('#acct').textContent='Invite (24 h, shown once): '+r.invite}catch(e){document.querySelector('#acct').textContent=e.message}};loadAccounts();
document.querySelector('#apply-schemes').onclick=()=>{const msg=document.querySelector('#msg'),box=document.querySelector('#policy');try{const p=JSON.parse(box.value);p.shell={...p.shell,allowSchemes:document.querySelector('#schemes').value.split(',').map(x=>x.trim()).filter(Boolean)};box.value=JSON.stringify(p,null,2);msg.textContent='Added. Save the policy, then restart.'}catch(e){msg.textContent=e.message}};
document.querySelector('#save').onclick=async()=>{const msg=document.querySelector('#msg');try{const body=document.querySelector('#policy').value;JSON.parse(body);const pv=await api('/admin/api/policy/preview',{method:'POST',body});if(!pv.changes.length){msg.textContent='No changes.';return}const weak=pv.loosens.length?'\\n\\nTHIS WEAKENS THE POLICY:\\n- '+pv.loosens.join('\\n- '):'';if(!confirm('Save these changes?\\n\\n'+pv.changes.join('\\n')+weak))return;const r=await api('/admin/api/policy',{method:'PUT',headers:{'x-policy-version':policyVersion,'x-confirm-loosen':weak?'yes':'no'},body});policyVersion=r.version;msg.textContent='Saved. Restart required.';document.querySelector('#lint').textContent=JSON.stringify(r.lint,null,2)}catch(e){msg.textContent=e.message}};load();
</script></body></html>`;}
