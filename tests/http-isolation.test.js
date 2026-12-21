import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {startHttpServer} from '../src/http.js';

const post=(base,token,body,session)=>fetch(`${base}/mcp`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...(session?{'mcp-session-id':session,'mcp-protocol-version':'2025-11-25'}:{})},body:JSON.stringify(body)});

test('HTTP workspaces stay isolated across grants and MCP sessions, even for the same GitHub user',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-isolation-')),root=path.join(tmp,'root');fs.mkdirSync(root);const previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=path.join(tmp,'state');
 const app=await startHttpServer(validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true},session:{isolateWorkspaces:true}}),{host:'127.0.0.1',port:0,admin:false,oauth:false});await once(app.server,'listening');
 t.after(async()=>{await app.close();fs.rmSync(tmp,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});
 const base=`http://127.0.0.1:${app.server.address().port}`,grants=['grant-a','grant-b','grant-c'].map((session,i)=>({token:`token-${i}-`+'x'.repeat(32),session}));
 for(const{token,session}of grants)app.state.addGrant({access:token,refresh:`refresh-${session}`+'x'.repeat(32),sub:'github:alice',login:'alice',session,clientId:'client'});
 const initialized=[];for(const grant of grants.slice(0,2)){const res=await post(base,grant.token,{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}});assert.equal(res.status,200);initialized.push({grant,sid:res.headers.get('mcp-session-id')});}assert.notEqual(initialized[0].sid,initialized[1].sid);
 const call=async({grant,sid},id,name,args)=>{const res=await post(base,grant.token,{jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}},sid);assert.equal(res.status,200);return(await res.json()).result.content[0].text;};
 const wrote=await call(initialized[0],2,'mizan_write',{path:'private.txt',content:'only this session'});assert.match(wrote,/sha256/);
 const otherSession=await call(initialized[1],3,'mizan_read',{path:'private.txt'});assert.match(otherSession,/not_found|does not exist/i);
 const thirdGrant={grant:grants[2],sid:null};const secondSessionRes=await post(base,thirdGrant.grant.token,{jsonrpc:'2.0',id:4,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}});assert.equal(secondSessionRes.status,200);const secondSession={...thirdGrant,sid:secondSessionRes.headers.get('mcp-session-id')};
 const anotherGrant=await call(secondSession,5,'mizan_read',{path:'private.txt'});assert.match(anotherGrant,/not_found|does not exist/i);
 const list=JSON.parse(await call(secondSession,6,'mizan_workspace',{action:'list'}));assert.equal(list.workspaces.length,3);const oldWorkspace=list.workspaces.find(x=>!x.current&&x.files>0);assert.ok(oldWorkspace);
 const adopted=JSON.parse(await call(secondSession,7,'mizan_workspace',{action:'adopt',workspace_id:oldWorkspace.workspace_id}));assert.equal(adopted.files,1);assert.match(await call(secondSession,8,'mizan_read',{path:'private.txt'}),/only this session/);
 await call(secondSession,9,'mizan_add_var',{name:'TEMP_KEY',value:'private'});const rotated=JSON.parse(await call(secondSession,10,'mizan_new_environment',{label:'clean'}));assert.equal(rotated.label,'clean');assert.equal(rotated.carried_files,false);assert.deepEqual(JSON.parse(await call(secondSession,11,'mizan_list_vars',{})),[]);assert.match(await call(secondSession,12,'mizan_read',{path:'private.txt'}),/not_found|does not exist/i);
 const stopped=JSON.parse(await call(secondSession,13,'mizan_stop',{title:'Done',reason:'Task completed',reset_environment:false,directive:'none'}));assert.equal(stopped.action,'stop');assert.equal(stopped.directive,null);
 const bobToken='token-bob-'+'y'.repeat(32);app.state.addGrant({access:bobToken,refresh:'refresh-bob-'+'y'.repeat(32),sub:'github:bob',login:'bob',session:'grant-bob',clientId:'client'});const bobInit=await post(base,bobToken,{jsonrpc:'2.0',id:14,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}});assert.equal(bobInit.status,200);const bobSession={grant:{token:bobToken},sid:bobInit.headers.get('mcp-session-id')};const bobWorkspaces=JSON.parse(await call(bobSession,15,'mizan_workspace',{action:'list'}));assert.equal(bobWorkspaces.workspaces.length,1);assert.equal(bobWorkspaces.workspaces[0].files,0);assert.equal(bobWorkspaces.workspaces.some(x=>x.workspace_id===oldWorkspace.workspace_id),false);
});
