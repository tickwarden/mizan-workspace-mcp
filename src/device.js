// AI-written (Claude): OAuth 2.0 device authorization grant (RFC 8628) for local accounts,
// ported from the hardtools device flow. For clients that cannot receive a browser redirect.
import crypto from 'node:crypto';
import {DurableMap} from './durable-map.js';

export const DEVICE_GRANT='urn:ietf:params:oauth:grant-type:device_code';
const TTL=600_000,INTERVAL=5,MAX_PENDING=500,ALPHABET='BCDFGHJKLMNPQRSTVWXZ23456789';
const random=n=>crypto.randomBytes(n).toString('base64url');
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const normal=code=>String(code??'').toUpperCase().replace(/[^A-Z0-9]/g,'').replace(/^(.{4})(.{4})$/,'$1-$2');

export function createDeviceFlow({state,accounts,audit,enabled,clientIp}){
 const pending=new DurableMap(state.dir,'device-codes',v=>v.expires<Date.now()),hits=new Map();
 const prune=()=>pending.prune();
 function limited(req,bucket,max){const key=`${bucket}:${clientIp(req)}`,now=Date.now();let b=hits.get(key);if(!b||now-b.start>TTL){if(hits.size>10_000)hits.clear();b={n:0,start:now};hits.set(key,b);}return++b.n>max;}
 const send=(res,status,body)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(body));};
 function page(res,status,body){res.writeHead(status,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'same-origin','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"});res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mizan device sign-in</title><style>body{font:16px system-ui;max-width:400px;margin:10vh auto;padding:1rem}input,button{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;margin:.3rem 0}</style><h1>Device sign-in</h1>${body}`);}
 function findByUserCode(code){prune();const wanted=normal(code);return[...pending.values()].find(x=>x.userCode===wanted&&!x.grant);}
 function authorize(req,res,body,base){
  if(!enabled)return send(res,404,{error:'not_found'});
  if(limited(req,'start',30))return send(res,429,{error:'slow_down'});
  const client=state.client(body.get('client_id'));if(!client)return send(res,400,{error:'invalid_client'});
  prune();if(pending.size>=MAX_PENDING)return send(res,429,{error:'slow_down'});
  const deviceCode=random(32),userCode=normal(Array.from({length:8},()=>ALPHABET[crypto.randomInt(ALPHABET.length)]).join(''));
  pending.set(deviceCode,{clientId:client.id,clientName:client.name,userCode,expires:Date.now()+TTL,polled:0,grant:null});
  return send(res,200,{device_code:deviceCode,user_code:userCode,verification_uri:`${base}/device`,verification_uri_complete:`${base}/device?user_code=${userCode}`,expires_in:TTL/1000,interval:INTERVAL});
 }
 async function verify(req,res,u,base,readForm){
  if(!enabled)return page(res,404,'<p>Local accounts are disabled.</p>');
  if(req.method==='GET'){
   const code=u.searchParams.get('user_code');
   if(code){if(limited(req,'lookup',30))return page(res,429,'<p>Too many attempts. Wait ten minutes.</p>');const row=findByUserCode(code);
    if(row)return page(res,200,`<p><strong>${esc(row.clientName)}</strong> (name chosen by the client) asks for access to your workspace. Continue only if you started this yourself and the code <strong>${esc(row.userCode)}</strong> matches.</p><form method="post" action="/device"><input type="hidden" name="user_code" value="${esc(row.userCode)}"><input name="user" placeholder="Username" autocomplete="username" required><input name="password" type="password" placeholder="Password" autocomplete="current-password" required><button>Approve</button></form>`);}
   return page(res,200,`${code?'<p>Unknown or expired code.</p>':''}<form method="get" action="/device"><input name="user_code" placeholder="XXXX-XXXX" autocomplete="off" required><button>Continue</button></form>`);
  }
  if(req.method!=='POST')return page(res,405,'<p>Method not allowed.</p>');
  if(req.headers.origin&&req.headers.origin!==new URL(base).origin)return page(res,403,'<p>Origin mismatch.</p>');
  if(limited(req,'approve',30))return page(res,429,'<p>Too many attempts. Wait ten minutes.</p>');
  const body=await readForm(req),user=String(body.get('user')||'').trim().toLowerCase();
  if(!await accounts.verify(user,body.get('password')||''))return page(res,401,'<p>Wrong username or password, or the account is locked.</p>');
  const row=findByUserCode(body.get('user_code'));if(!row)return page(res,400,'<p>Unknown or expired code.</p>');
  row.grant={sub:`local:${user}`,login:user,accountVersion:accounts.version(user)};pending.save();audit.write({type:'device_approved'});
  return page(res,200,'<p>Approved. Return to your device.</p>');
 }
 function token(res,body){
  const code=body.get('device_code'),row=pending.get(code);
  if(!row||row.clientId!==body.get('client_id'))return send(res,400,{error:'invalid_grant'});
  const now=Date.now();if(row.expires<now){pending.delete(code);return send(res,400,{error:'expired_token'});}
  if(!row.grant){const early=now-row.polled<(INTERVAL-1)*1000;row.polled=now;return send(res,400,{error:early?'slow_down':'authorization_pending'});}
  pending.delete(code);
  if(accounts.version(row.grant.login)!==row.grant.accountVersion)return send(res,400,{error:'access_denied'});
  const access=random(32),refresh=random(48),{sub,login,accountVersion}=row.grant;
  Object.assign(state.addGrant({access,refresh,sub,login,session:random(24),clientId:row.clientId}),{accountVersion});state.save();
  return send(res,200,{access_token:access,token_type:'Bearer',expires_in:3600,refresh_token:refresh,scope:'mcp'});
 }
 return{authorize,verify,token};
}
