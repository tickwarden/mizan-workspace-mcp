import {safeFetchRaw} from './net-safe.js';

const CLIENT_HOSTS=new Set(['claude.ai','claude.com','chatgpt.com']);
const MAX_BYTES=64*1024,MAX_CACHE=100,TTL_MS=60*60*1000;
const CLIENT_POLICY={network:{enabled:true,allowDomains:[...CLIENT_HOSTS],denyDomains:['localhost','*.localhost','*.local','*.internal'],ports:[443],maxBytes:MAX_BYTES,timeoutMs:5000}};
const cache=new Map();

export function isCimdClientId(value){
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&u.pathname!=='/'&&CLIENT_HOSTS.has(u.hostname.toLowerCase());}catch{return false;}
}

function validateDocument(clientId,doc,allowRedirect){
 if(!doc||typeof doc!=='object'||Array.isArray(doc)||doc.client_id!==clientId)return null;
 // AI-written (Claude): a document may prefer another method as long as it also lists "none".
 if(doc.token_endpoint_auth_methods_supported===undefined&&doc.token_endpoint_auth_method!==undefined&&doc.token_endpoint_auth_method!=='none')return null;
 if(doc.token_endpoint_auth_methods_supported!==undefined&&(!Array.isArray(doc.token_endpoint_auth_methods_supported)||!doc.token_endpoint_auth_methods_supported.includes('none')))return null;
 if(doc.grant_types!==undefined&&(!Array.isArray(doc.grant_types)||!doc.grant_types.includes('authorization_code')))return null;
 if(doc.response_types!==undefined&&(!Array.isArray(doc.response_types)||!doc.response_types.includes('code')))return null;
 if(!Array.isArray(doc.redirect_uris)||doc.redirect_uris.length<1||doc.redirect_uris.length>10)return null;
 const redirects=[...new Set(doc.redirect_uris)];
 if(redirects.length!==doc.redirect_uris.length||redirects.some(uri=>typeof uri!=='string'||uri.length>2048||!allowRedirect(uri)))return null;
 return{id:clientId,name:typeof doc.client_name==='string'?doc.client_name.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,120):'OAuth client',redirect_uris:redirects,token_endpoint_auth_method:'none',cimd:true};
}

export async function resolveCimdClient(clientId,allowRedirect,get=safeFetchRaw){
 if(!isCimdClientId(clientId))return null;
 const now=Date.now(),existing=cache.get(clientId);if(existing&&existing.expires>now)return existing.client;if(existing)cache.delete(clientId);
 let response;try{response=await get(CLIENT_POLICY,clientId,{maxBytes:MAX_BYTES});}catch{return null;}
 if(!response||response.url!==clientId||response.redirects!==0||response.status!==200||response.bytes>MAX_BYTES||!/^application\/json(?:\s*;|$)/i.test(response.content_type||''))return null;
 let doc;try{doc=JSON.parse(response.body);}catch{return null;}
 const client=validateDocument(clientId,doc,allowRedirect);if(!client)return null;
 while(cache.size>=MAX_CACHE)cache.delete(cache.keys().next().value);
 cache.set(clientId,{client,expires:now+TTL_MS});return client;
}

export function clearCimdCache(){cache.clear();}
