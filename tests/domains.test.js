// AI-written (Claude)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {addDomain,getDomain,listDomains,editDomain,removeDomain,proxyDomain,ownsPort} from '../src/domains.js';

process.env.MIZAN_STATE_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-dom-'));
const policy={admin:{port:8787},domains:{enabled:true,maxPerAccount:2}};
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));
const get=(port,host)=>new Promise((res,rej)=>http.get({host:'127.0.0.1',port,headers:{host}},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>res([r.statusCode,b]));}).on('error',rej));

test('rejects reserved names and ports, hides other accounts',()=>{
 for(const hostname of ['localhost','a.fly.dev','1.2.3.4','bad_name.com'])assert.throws(()=>addDomain(policy,'a','/tmp',{hostname,port:3000}));
 assert.throws(()=>addDomain(policy,'a','/tmp',{hostname:'x.example.com',port:8787}),/port_not_allowed/);
 addDomain(policy,'a','/tmp',{hostname:'x.example.com',port:3000});
 assert.deepEqual(listDomains('b'),[]);
 assert.throws(()=>editDomain(policy,'b','/tmp',{hostname:'x.example.com',enabled:false}),/domain_not_found/);
 removeDomain('a',{hostname:'x.example.com'});
});

test('routes only after TXT proof and only to the owner workspace',{skip:process.platform!=='linux'},async t=>{
 const app=http.createServer((q,r)=>r.end('from-app')),front=http.createServer((q,r)=>{if(!proxyDomain(policy,q,r)){r.statusCode=421;r.end();}});
 t.after(()=>{app.close();front.close();});
 const appPort=await listen(app),frontPort=await listen(front);
 const added=addDomain(policy,'a',process.cwd(),{hostname:'app.example.com',port:appPort});
 assert.equal((await get(frontPort,'app.example.com'))[0],421);
 assert.equal((await getDomain('a',{hostname:'app.example.com'},async()=>[['wrong']])).verified,false);
 assert.equal((await getDomain('a',{hostname:'app.example.com'},async()=>[[added.dns_txt.value]])).verified,true);
 assert.deepEqual(await get(frontPort,'app.example.com'),[200,'from-app']);
 const other=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-other-'));
 assert.equal(ownsPort(other,appPort),false);
 editDomain(policy,'a',other,{hostname:'app.example.com',port:appPort});
 assert.equal((await get(frontPort,'app.example.com'))[0],502);
});
