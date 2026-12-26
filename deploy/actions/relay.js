// AI-written (Claude). Cloudflare Worker: one permanent address in front of a changing quick tunnel.
const TUNNEL=/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;
const same=async(a,b)=>{
 const [x,y]=await Promise.all([a,b].map(async v=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v)))));
 return x.reduce((d,v,i)=>d|(v^y[i]),0)===0;
};
export async function handle(request,env,fetcher=fetch){
 const url=new URL(request.url);
 if(url.pathname==='/__relay/origin'){
  const secret=env.RELAY_SECRET||'';
  if(request.method!=='PUT'||secret.length<32||!await same(request.headers.get('authorization')||'',`Bearer ${secret}`))return new Response('Forbidden',{status:403});
  const origin=(await request.text()).trim();
  if(!TUNNEL.test(origin))return new Response('Bad origin',{status:400});
  await env.RELAY.put('origin',origin,{expirationTtl:6*3600});
  return new Response(null,{status:204});
 }
 const origin=await env.RELAY.get('origin');
 if(!origin)return new Response('Server is offline',{status:503,headers:{'retry-after':'60'}});
 const headers=new Headers(request.headers);
 headers.delete('host');
 headers.set('x-mizan-client-ip',request.headers.get('cf-connecting-ip')||'unknown');
 return fetcher(new Request(origin+url.pathname+url.search,{method:request.method,headers,body:request.body,redirect:'manual',duplex:'half'}));
}
export default {fetch:(request,env)=>handle(request,env)};
