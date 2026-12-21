import test from 'node:test';
import assert from 'node:assert/strict';
import {clearCimdCache,isCimdClientId,resolveCimdClient} from '../src/oauth-cimd.js';

const clientId='https://claude.ai/oauth/mcp-oauth-client-metadata';
const doc={client_id:clientId,client_name:'Claude',redirect_uris:['https://claude.ai/api/mcp/auth_callback'],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'};
const response=(overrides={})=>({url:clientId,status:200,redirects:0,bytes:Buffer.byteLength(JSON.stringify(doc)),content_type:'application/json',body:JSON.stringify(doc),...overrides});

test('CIMD accepts only HTTPS metadata URLs on Claude-owned hosts',()=>{
 assert.equal(isCimdClientId(clientId),true);
 assert.equal(isCimdClientId('http://claude.ai/oauth/client'),false);
 assert.equal(isCimdClientId('https://claude.ai.evil.test/client'),false);
 assert.equal(isCimdClientId('https://user@claude.ai/client'),false);
 assert.equal(isCimdClientId('https://claude.ai:8443/client'),false);
 assert.equal(isCimdClientId('https://attacker.test/client'),false);
});

test('CIMD resolution validates identity, redirect allowlist, content size and redirect policy',async()=>{
 clearCimdCache();let requests=0;
 const get=async(policy,url,options)=>{requests++;assert.equal(url,clientId);assert.equal(options.maxBytes,64*1024);return response();};
 const resolved=await resolveCimdClient(clientId,uri=>uri==='https://claude.ai/api/mcp/auth_callback',get);
 assert.deepEqual(resolved,{id:clientId,name:'Claude',redirect_uris:['https://claude.ai/api/mcp/auth_callback'],token_endpoint_auth_method:'none',cimd:true});
 await resolveCimdClient(clientId,()=>true,get);assert.equal(requests,1,'metadata is cached after validation');
 clearCimdCache();
 const badResponses=[response({url:'https://claude.ai/elsewhere'}),response({redirects:1}),response({status:302}),response({bytes:64*1024+1}),response({content_type:'text/html'}),response({body:'not-json'}),response({body:JSON.stringify({...doc,client_id:'https://evil.test/client'})}),response({body:JSON.stringify({...doc,token_endpoint_auth_method:'client_secret_basic'})})];
 for(const bad of badResponses){const result=await resolveCimdClient(clientId,()=>true,async()=>bad);assert.equal(result,null);clearCimdCache();}
 const rejected=await resolveCimdClient(clientId,()=>false,get);assert.equal(rejected,null);
});
