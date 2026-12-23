import test from 'node:test';
import assert from 'node:assert/strict';
import {imageSearch,thumbnailOK} from '../src/image-search.js';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';

const png=(width=8,height=8)=>{const b=Buffer.alloc(33);Buffer.from('89504e470d0a1a0a','hex').copy(b);b.writeUInt32BE(13,8);b.write('IHDR',12,'ascii');b.writeUInt32BE(width,16);b.writeUInt32BE(height,20);return b;};
function policy(network={}){return validatePolicy({profile:'balanced',roots:[process.cwd()],network:{enabled:true,allowDomains:['commons.wikimedia.org','upload.wikimedia.org'],...network}});}
function fixture({thumbnail='https://upload.wikimedia.org/thumb/image.png',mime='image/png',image=png()}={}){
 const requests=[];const get=async(p,url,options={})=>{requests.push({url,options});if(url.startsWith('https://commons.wikimedia.org/')){const body=JSON.stringify({query:{pages:[{pageid:42,index:1,title:'File:Sample.png',imageinfo:[{width:8,height:8,mime,thumburl:thumbnail,extmetadata:{Artist:{value:'Example &amp; artist'},LicenseShortName:{value:'CC BY'}}}]}]}});return{url,status:200,content_type:'application/json',body,bytes:Buffer.byteLength(body)};}return{url,status:200,content_type:'image/png',body_bytes:image,bytes:image.length};};return{requests,get};}

test('Wikimedia search metadata is returned without previews when requested',async()=>{const f=fixture();const result=await imageSearch(policy(),{query:'sample',previews:false},f.get);assert.equal(result.content.filter(x=>x.type==='text').length,2);const metadata=JSON.parse(result.content[1].text);assert.equal(metadata.source,'https://commons.wikimedia.org/?curid=42');assert.equal(metadata.artist,'Example & artist');assert.equal(f.requests.length,1);});
test('only small header-checked PNG previews are attached',async()=>{const f=fixture();const result=await imageSearch(policy(),{query:'sample'},f.get);assert.equal(result.content.filter(x=>x.type==='image').length,1);assert.equal(f.requests[1].options.allowImages,true);assert.equal(f.requests[1].options.maxBytes,256*1024);});
test('thumbnail URLs outside the fixed Wikimedia hosts are never fetched',async()=>{const f=fixture({thumbnail:'https://evil.example/x.png'});const result=await imageSearch(policy(),{query:'sample'},f.get);assert.equal(f.requests.length,1);assert.match(result.content.at(-1).text,/Preview unavailable/);});
test('invalid raster headers and oversized image dimensions are rejected',async()=>{const invalid=Buffer.from('not an image');const f=fixture({image:invalid});const result=await imageSearch(policy(),{query:'sample'},f.get);assert.equal(result.content.some(x=>x.type==='image'),false);const tooBig=png(2000,10);assert.equal(thumbnailOK(tooBig,'image/png'),false);assert.equal(thumbnailOK(png(),'image/png'),true);});
test('image search validates query, budgets and network availability',async()=>{const f=fixture();await assert.rejects(imageSearch(policy({enabled:false}),{query:'x'},f.get),/network_disabled/);await assert.rejects(imageSearch(policy(),{query:'x',limit:11},f.get),/pagination_out_of_range/);await assert.rejects(imageSearch(policy(),{query:' '.repeat(3)},f.get),/query_must/);});
test('image tool is hidden when network is disabled and policy disablement is honored',()=>{const off=validatePolicy({roots:[process.cwd()]});assert.equal(new ToolEngine(off,null).definitions().some(x=>x.name==='mizan_image_search'),false);const on=policy();assert.equal(new ToolEngine(on,null).definitions().some(x=>x.name==='mizan_image_search'),true);const disabled=validatePolicy({profile:'balanced',roots:[process.cwd()],network:{enabled:true,allowDomains:['commons.wikimedia.org']},tools:{disabled:['mizan_image_search']}});assert.equal(new ToolEngine(disabled,null).definitions().some(x=>x.name==='mizan_image_search'),false);});

test('Fabric logo intent uses only the official allowlisted project asset and reports no assumed license',async()=>{
 const p=policy({allowDomains:['fabricmc.net']}),asset='https://fabricmc.net/assets/logo.png';let calls=0;
 const metadata=await imageSearch(p,{query:'Minecraft Fabric logo',previews:false},async(policy,url)=>{calls++;assert.equal(url,asset);return{url,status:200,content_type:'image/png',body_bytes:png(52,56),bytes:33,redirects:0};});
 assert.equal(calls,0);assert.match(metadata.content[0].text,/Official project source/);const details=JSON.parse(metadata.content[1].text);assert.equal(details.source,'https://fabricmc.net/');assert.equal(details.image_url,asset);assert.equal(details.width,52);assert.equal(details.height,56);assert.equal(details.license,null);
 const preview=await imageSearch(p,{query:'Fabric logo'},async(policy,url,options)=>{calls++;assert.equal(url,asset);assert.equal(options.allowImages,true);return{url,status:200,content_type:'image/png',body_bytes:png(52,56),bytes:33,redirects:0};});assert.equal(calls,1);assert.equal(preview.content.filter(x=>x.type==='image').length,1);
});

test('Fabric asset allowlist and logo filters fail closed without Commons fallback',async()=>{
 const f=fixture();await assert.rejects(imageSearch(policy(),{query:'Fabric logo',previews:false},f.get),/fabric_logo_domain_not_allowlisted/);assert.equal(f.requests.length,0);
 const p=policy({allowDomains:['fabricmc.net']});const filtered=await imageSearch(p,{query:'Minecraft Fabric logo',file_type:'jpeg'},f.get);assert.match(filtered.content[0].text,/No official Fabric logo/);assert.equal(f.requests.length,0);
 const unknown=await imageSearch(p,{query:'Minecraft Forge logo'},f.get);assert.match(unknown.content[0].text,/No verified official/);assert.equal(f.requests.length,0);
 const redirect=await imageSearch(p,{query:'Minecraft Fabric logo'},async()=>({url:'https://evil.example/logo.png',status:200,content_type:'image/png',body_bytes:png(52,56),bytes:33,redirects:1}));assert.match(redirect.content[0].text,/could not be fetched/);
});


test('Wikimedia maxlag responses are retried once with a bounded delay',async()=>{
 const f=fixture();let attempts=0;
 const result=await imageSearch(policy(),{query:'sample',previews:false},async(p,url,options)=>{
  attempts++;
  if(attempts===1)return{url,status:200,content_type:'application/json',body:JSON.stringify({error:{code:'maxlag',info:'Waiting for replicas'}}),bytes:64};
  return f.get(p,url,options);
 });
 assert.equal(attempts,2);
 assert.equal(result.content.filter(x=>x.type==='text').length,2);
});

test('a briefly overloaded Commons search is retried, other API errors are not',async()=>{
 const ok=fixture();let calls=0;const busy=code=>async(p,url,options)=>{calls++;return calls<3?{url,status:200,content_type:'application/json',bytes:10,body:JSON.stringify({error:{code}})}:ok.get(p,url,options);};
 const result=await imageSearch(policy(),{query:'sample',previews:false},busy('cirrussearch-too-busy-error'));assert.equal(calls,3);assert.match(result.content[1].text,/Sample/);
 calls=0;await assert.rejects(imageSearch(policy(),{query:'sample',previews:false},busy('badvalue')),/commons_search_failed:badvalue/);assert.equal(calls,1);
});
