// Every option that 0.11.0 added to the tools for web pages and images, at least once.
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {EventEmitter} from 'node:events';
import {imageSearch} from '../src/image-search.js';
import {bench} from './helpers.js';

const PAGE='<html lang="tr"><head><title>Page</title><meta name="description" content="About &amp; more"><link rel="canonical" href="/here"><script src="/app.js"></script><script>var x=1;</script></head><body><!-- note --><h1>First</h1><p class="lead big" id="intro">Hello <b>world</b></p><h2>Prices</h2><p>Tea 5</p><h3>Old</h3><p>Tea 4</p><h2>Contact</h2><p>Mail <a href="/mail">write us</a> <a href="https://b.example/">B</a></p><form method="post" action="/send"><input type="text" name="q"><button>Go</button></form><img src="/i.png" alt="Picture"><div class="note">one<div>inner</div></div><div class="note">two</div><pre>a   b</pre></body></html>';
/** Answers every request itself; `seen` has what was asked. */
function web(t,body=PAGE,type='text/html; charset=utf-8'){
 const request=https.request,seen=[];t.after(()=>{https.request=request;});const state={body,type};
 https.request=(options,callback)=>{seen.push(options);const req=new EventEmitter();req.destroy=()=>{};req.setTimeout=()=>{};req.end=()=>setImmediate(()=>{const res=Object.assign(new EventEmitter(),{statusCode:200,headers:{'content-type':state.type},resume(){}});callback(res);res.emit('data',Buffer.from(state.body));res.emit('end');});return req;};
 return{seen,state,...bench(t,{network:{enabled:true,allowDomains:['*']}})};
}
const url='https://1.1.1.1/',inner=text=>/<untrusted_(?:web_content|html)[^>]*>([\s\S]*?)<\/untrusted/.exec(text)[1].trim();

test('mizan_fetch: find, section, headings, pick, language, if_hash',async t=>{
 const b=web(t),read=async args=>b.use('fetch',{url,...args}),text=async args=>inner((await read(args)).content);
 assert.equal(await text({headings:true}),'# First\n## Prices\n### Old\n## Contact');const prices=await text({section:'prices'});assert.match(prices,/Tea 5[\s\S]*### Old[\s\S]*Tea 4/);assert.doesNotMatch(prices,/Mail|Hello/);assert.doesNotMatch(await text({section:'Old'}),/Tea 5|Contact/);await b.fails('fetch',{url,section:'Nothing'},/section_not_found/);
 const places=await text({find:'tea'});assert.match(places,/Tea 5/);assert.match(places,/\[2 of 2 places\]$/);await read({language:'tr-TR'});assert.equal(b.seen.at(-1).headers['accept-language'],'tr-TR');await b.fails('fetch',{url,language:'x\r\nHost: a'},/invalid_language/);
 const {text_hash}=await read({});assert.deepEqual(await read({if_hash:text_hash}),{url,status:200,unchanged:true,text_hash});b.state.body=PAGE.replace('Tea 5','Tea 6');assert.match((await read({if_hash:text_hash})).content,/Tea 6/);
 b.state.body='{"items":[{"name":"çay","tags":["a","b"]}]}';b.state.type='application/json';assert.equal(await text({pick:'items[0].name'}),'çay');assert.equal(await text({pick:'items[0].tags'}),'["a","b"]');await b.fails('fetch',{url,pick:'items[0].price'},/pick_not_found: price, there is: name, tags/);await b.fails('fetch',{url,pick:'__proto__'},/pick_not_found/);
});
test('mizan_fetch_html: select, list, bare, strip_comments, minify, if_hash',async t=>{
 const b=web(t),read=args=>b.use('fetch_html',{url,...args}),html=async args=>inner(await read(args)),rows=async list=>inner((await read({list})).content).split('\n');
 assert.equal(await html({select:'.note'}),'<div class="note">one<div>inner</div></div>\n<div class="note">two</div>');assert.match(await html({select:'p#intro.big'}),/^<p class="lead big" id="intro">Hello <b>world<\/b><\/p>$/);await b.fails('fetch_html',{url,select:'.none'},/select_found_nothing/);await b.fails('fetch_html',{url,select:'div > p'},/select_takes/);
 assert.deepEqual(await rows('links'),['https://1.1.1.1/mail write us','https://b.example/ B']);assert.deepEqual(await rows('images'),['https://1.1.1.1/i.png Picture']);assert.deepEqual(await rows('scripts'),['https://1.1.1.1/app.js','(inline)']);assert.ok((await rows('meta')).includes('description: About & more'));assert.deepEqual(await rows('forms'),['form POST https://1.1.1.1/send','input[text] q','button'].map((x,i)=>i?`  ${x}`:x));
 assert.equal(await html({select:'#intro',bare:true}),'<p>Hello <b>world</b></p>');assert.doesNotMatch(await html({strip_comments:true}),/<!-- note/);b.state.body='<p>a  b</p>\n  <p>c</p><pre>a   b</pre>';assert.equal(await html({minify:true}),'<p>a b</p><p>c</p><pre>a   b</pre>');
 const hash=/text_hash=([a-f0-9]+)/.exec(await read({}))[1];assert.equal((await read({if_hash:hash})).unchanged,true);
});
test('mizan_image_search: license, min_width, category, exclude, sort, credit',async()=>{
 const image=(pageid,title,width,license)=>({pageid,index:pageid,title:`File:${title}`,imageinfo:[{width,height:100,mime:'image/jpeg',extmetadata:{Artist:{value:'Ada'},LicenseShortName:{value:license}}}]});let asked;
 const get=async(p,address)=>{asked=new URL(address).searchParams;const body=JSON.stringify({query:{pages:[image(1,'A.jpg',3000,'CC BY-SA 4.0'),image(2,'B.jpg',3000,'CC BY 4.0'),image(3,'C.jpg',900,'CC BY 4.0'),image(4,'D.jpg',3000,'CC0')]}});return{url:address,status:200,content_type:'application/json',body,bytes:body.length};};
 const policy={network:{enabled:true,allowDomains:['*'],maxBytes:1e6,timeoutMs:5000}},search=async args=>(await imageSearch(policy,{query:'cat',previews:false,...args},get)).content.slice(1).map(x=>JSON.parse(x.text));
 const found=await search({license:'cc_by',min_width:1000,category:'Cats "in" art',exclude:['drawing'],sort:'newest',credit:true});assert.deepEqual(found.map(x=>x.title),['File:B.jpg']);assert.equal(found[0].credit,`B by Ada, CC BY 4.0, via Wikimedia Commons (${found[0].source})`);
 assert.equal(asked.get('gsrsearch'),'filetype:bitmap cat haslicense:attribution filewidth:>999 incategory:"Cats  in  art" -"drawing"');assert.equal(asked.get('gsrsort'),'create_timestamp_desc');assert.deepEqual((await search({license:'public_domain'})).map(x=>x.title),['File:D.jpg']);assert.deepEqual((await search({license:'cc_by_sa'})).map(x=>x.title),['File:A.jpg']);assert.equal((await search({}))[0].credit,undefined);
});
