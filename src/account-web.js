// AI-written (Claude): self-service account portal, ported from the hardtools settings pages.
import {DurableMap} from './durable-map.js';
import crypto from 'node:crypto';
import {toolDefinitions} from './tools.js';
import {ACCOUNT_ERRORS} from './accounts.js';
import {loadToolPreferences,saveToolPreferences} from './preferences.js';

const COOKIE='mizan_acct',TTL=8*3600_000,ALWAYS_ON=new Set(['mizan_status']);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const random=n=>crypto.randomBytes(n).toString('base64url');
const same=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y);};

export function createAccountWeb({accounts,workspaceStore,policy,audit,enabled,onRevoke,clientIp}){
 const sessions=new DurableMap(accounts.dir,'account-sessions',s=>s.expires<Date.now()),attempts=new Map();
 const signup=policy.oauth.signup;
 function page(res,status,title,body,headers={}){
  res.writeHead(status,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'same-origin','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",...headers});
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>:root{color-scheme:light dark}body{font:16px system-ui;max-width:640px;margin:6vh auto;padding:1rem}input,button{font:inherit;padding:.5rem;margin:.25rem 0;box-sizing:border-box}input:not([type=hidden]){width:100%}section{border:1px solid #8886;border-radius:12px;padding:1rem;margin:1rem 0}li{display:flex;justify-content:space-between;gap:1rem}ul{padding:0}</style><h1>${esc(title)}</h1>${body}</html>`);
 }
 const redirect=(res,location,headers={})=>{res.writeHead(303,{location,'cache-control':'no-store',...headers});res.end();};
 const cookieValue=req=>(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(`${COOKIE}=`))?.slice(COOKIE.length+1);
 function current(req){const id=cookieValue(req),s=id&&sessions.get(id);if(!s)return null;if(s.expires<Date.now()||accounts.version(s.user)!==s.version){sessions.delete(id);return null;}return{id,...s};}
 function signIn(res,user,secure){
  sessions.prune();if(sessions.size>=2000)sessions.dropOldest();
  const id=random(32);sessions.set(id,{user,version:accounts.version(user),csrf:random(24),expires:Date.now()+TTL});
  redirect(res,'/account',{'set-cookie':`${COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/account; Max-Age=${TTL/1000}${secure?'; Secure':''}`});
 }
 function limited(req){const ip=clientIp(req),now=Date.now();let b=attempts.get(ip);if(!b||now-b.start>600_000){if(attempts.size>10_000)attempts.clear();b={n:0,start:now};attempts.set(ip,b);}return++b.n>30;}
 function signInPage(res,invite,notice=''){
  const needsInvite=signup==='invite'||(signup==='first'&&!accounts.firstVisitorMayRegister());
  const register=signup!=='off'?`<section><h2>Create account</h2><form method="post" action="/account/register"><input name="user" placeholder="Username" autocomplete="username" required><input name="password" type="password" placeholder="Password (12+ characters)" autocomplete="new-password" required>${needsInvite?`<input name="invite" placeholder="Invite code" value="${esc(invite)}" autocomplete="off" required>`:''}<button>Create</button></form></section>`:'';
  page(res,200,'Mizan account',`${notice?`<p><strong>${esc(notice)}</strong></p>`:''}<section><h2>Sign in</h2><form method="post" action="/account/login"><input name="user" placeholder="Username" autocomplete="username" required><input name="password" type="password" placeholder="Password" autocomplete="current-password" required><button>Sign in</button></form></section>${register}`);
 }
 function dashboard(req,res,session,base,notice=''){
  const{user,csrf}=session,owner=`local:${user}`,known=toolDefinitions().map(x=>x.name),off=loadToolPreferences(owner,known),blocked=new Set(policy.tools.disabled);
  const form=(action,inner,label)=>`<form method="post" action="/account/${action}"><input type="hidden" name="csrf" value="${csrf}">${inner}<button>${label}</button></form>`;
  const tools=known.map(name=>`<li><code>${name}</code>${ALWAYS_ON.has(name)?'<span>always on</span>':blocked.has(name)?'<span>off by operator</span>':form('tool',`<input type="hidden" name="tool" value="${name}"><input type="hidden" name="enabled" value="${off.has(name)}">`,off.has(name)?'Enable':'Disable')}</li>`).join('');
  const spaces=workspaceStore.list(owner,null,{stats:false}).map(w=>`<li><code>${esc(w.workspace_id)}</code><span>${esc(w.label)} · ${esc(w.last_used_at)}</span></li>`).join('')||'<li>None yet.</li>';
  page(res,200,`Account: ${user}`,`${notice?`<p><strong>${esc(notice)}</strong></p>`:''}
<section><h2>Your MCP URL</h2><input readonly value="${esc(`${base}/lc/${accounts.connector(user)}`)}"><p>${policy.oauth.connectorSignIn?'Add it to Claude or ChatGPT as a custom connector. It signs in by itself, so keep it as secret as your password. Replacing it ends the sign-ins made with it.':'Add it to Claude or ChatGPT, then sign in with this account.'}</p>${form('rotate','','Replace URL')}</section>
<section><h2>Tools</h2><ul>${tools}</ul></section>
<section><h2>Workspaces</h2><ul>${spaces}</ul></section>
<section><h2>Password</h2><p>A new password ends every sign-in and replaces the URL above.</p>${form('password','<input name="current" type="password" placeholder="Current password" autocomplete="current-password" required><input name="next" type="password" placeholder="New password" autocomplete="new-password" required>','Change password')}</section>
<section><h2>Sessions</h2>${form('signout-all','','Sign out everywhere')}${form('logout','','Sign out here')}</section>
<section><h2>Delete account</h2><p>Access ends now. Files stay on the server, and the username cannot be reused.</p>${form('delete',`<input name="confirm" placeholder="Type ${esc(user)} to confirm" autocapitalize="none" autocorrect="off" spellcheck="false" required>`,'Delete account')}</section>`);
 }
 return async function handle(req,res,u,{base,readForm}){
  const invite=/^\/invite\/([A-Za-z0-9-]{12,20})$/.exec(u.pathname);
  if(u.pathname!=='/account'&&!u.pathname.startsWith('/account/')&&!invite)return false;
  const fail=(status,error)=>{page(res,status,'Mizan account',`<p>${esc(error)}</p><p><a href="/account">Back</a></p>`);return true;};
  if(!enabled)return fail(404,'Local accounts are disabled.');
  if(invite&&req.method==='GET'){redirect(res,`/account?invite=${invite[1]}`);return true;}
  if(u.pathname==='/account'&&req.method==='GET'){const s=current(req);if(s)dashboard(req,res,s,base);else signInPage(res,u.searchParams.get('invite')||'');return true;}
  if(req.method!=='POST')return fail(405,'Method not allowed.');
  if(req.headers.origin&&req.headers.origin!==new URL(base).origin)return fail(403,'Origin mismatch.');
  const body=await readForm(req),secure=base.startsWith('https:'),user=String(body.get('user')||'').trim().toLowerCase();
  if(u.pathname==='/account/login'||u.pathname==='/account/register'){
   if(limited(req))return fail(429,'Too many attempts. Wait ten minutes.');
   if(u.pathname==='/account/login'){if(!await accounts.verify(user,body.get('password')||''))return fail(401,'Wrong username or password, or the account is locked.');}
   else{
    if(signup==='off')return fail(403,'Registration is closed.');
    const code=(body.get('invite')||'').trim(),options={};
    if(signup==='invite')options.invite=code;else if(signup==='first'){if(code)options.invite=code;else options.onlyIfEmpty=true;}
    try{await accounts.create(user,body.get('password')||'',options);audit.write({type:'local_account_created'});}catch(e){if(!ACCOUNT_ERRORS[e.message])throw e;return fail(400,ACCOUNT_ERRORS[e.message]);}
   }
   signIn(res,user,secure);return true;
  }
  const s=current(req);if(!s||!same(body.get('csrf')||'',s.csrf))return fail(403,'Session expired. Sign in again.');
  const owner=`local:${s.user}`;
  try{
   if(u.pathname==='/account/logout'){sessions.delete(s.id);redirect(res,'/account',{'set-cookie':`${COOKIE}=; HttpOnly; SameSite=Strict; Path=/account; Max-Age=0`});return true;}
   if(u.pathname==='/account/rotate')accounts.rotateConnector(s.user);
   else if(u.pathname==='/account/tool'){
    const known=toolDefinitions().map(x=>x.name),tool=body.get('tool');if(!known.includes(tool)||ALWAYS_ON.has(tool))return fail(400,'That tool cannot be changed.');
    const off=loadToolPreferences(owner,known);if(body.get('enabled')==='true')off.delete(tool);else off.add(tool);saveToolPreferences(owner,off);
   }else if(u.pathname==='/account/password'){
    if(!await accounts.verify(s.user,body.get('current')||''))return fail(401,'Current password is wrong.');
    await accounts.setPassword(s.user,body.get('next')||'');onRevoke(owner);audit.write({type:'local_password_changed'});signIn(res,s.user,secure);return true;
   }else if(u.pathname==='/account/signout-all'){accounts.bumpVersion(s.user);onRevoke(owner);redirect(res,'/account');return true;}
   else if(u.pathname==='/account/delete'){
    // AI-written fix (Claude): user names are lower case; phone keyboards capitalise or add a space.
    if(String(body.get('confirm')||'').trim().toLowerCase()!==s.user)return fail(400,'Confirmation did not match.');
    accounts.remove(s.user);onRevoke(owner);audit.write({type:'local_account_deleted'});redirect(res,'/account');return true;
   }else return fail(404,'Not found.');
  }catch(e){if(!ACCOUNT_ERRORS[e.message])throw e;return fail(400,ACCOUNT_ERRORS[e.message]);}
  redirect(res,'/account');return true;
 };
}
