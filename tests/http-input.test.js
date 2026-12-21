import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {startHttpServer} from '../src/http.js';

test('HTTP MCP user input opens a one-time form; secret values stay hidden and are masked in shell output',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-http-input-'));const prev={state:process.env.MIZAN_STATE_DIR,public:process.env.MIZAN_PUBLIC_URL};process.env.MIZAN_STATE_DIR=path.join(tmp,'state');delete process.env.MIZAN_PUBLIC_URL;
 const root=path.join(tmp,'root');fs.mkdirSync(root);const policy=validatePolicy({profile:'balanced',roots:[root],shell:{enabled:true,allowCommands:['printenv'],envAllow:['PATH']}});const runtime=await startHttpServer(policy,{host:'127.0.0.1',port:0,admin:false,oauth:false});await once(runtime.server,'listening');
 t.after(async()=>{await runtime.close();fs.rmSync(tmp,{recursive:true,force:true});if(prev.state===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=prev.state;if(prev.public===undefined)delete process.env.MIZAN_PUBLIC_URL;else process.env.MIZAN_PUBLIC_URL=prev.public;});
 const address=runtime.server.address(),base=`http://127.0.0.1:${address.port}`,token=crypto.randomBytes(32).toString('base64url');runtime.state.addGrant({access:token,refresh:crypto.randomBytes(32).toString('base64url'),sub:'local:input',login:'test',session:'grant-input',clientId:'test-client'});
 const init=await fetch(base+'/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}})});assert.equal(init.status,200);const sid=init.headers.get('mcp-session-id');
 const call=async(id,name,args={})=>{const r=await fetch(base+'/mcp',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','mcp-session-id':sid,'mcp-protocol-version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}})});assert.equal(r.status,200);return(await r.json()).result;};
 const created=await call(2,'mizan_user_input',{title:'Service credentials',fields:[{name:'token',title:'API token',secret:true},{name:'region',title:'Region',choices:['west','east']}]});const form=JSON.parse(created.content[0].text);const page=await fetch(form.url);assert.equal(page.status,200);assert.match(await page.text(),/type="password"/);
 const submitted=await fetch(form.url,{method:'POST',headers:{origin:base,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({'field_token':'very-secret-token-987','field_region':'west'})});assert.equal(submitted.status,200);
 const answer=await call(3,'mizan_user_input',{action:'get',request_id:form.request_id});const view=JSON.parse(answer.content[0].text);assert.equal(view.values.token,null);assert.equal(view.values.region,'west');
 const shell=await call(4,'mizan_shell',{argv:['printenv','MIZAN_USER_INPUT_TOKEN'],inherit_user_input:true});assert.match(shell.content[0].text,/\[redacted:MIZAN_USER_INPUT\]/);assert.doesNotMatch(shell.content[0].text,/very-secret-token-987/);
});
