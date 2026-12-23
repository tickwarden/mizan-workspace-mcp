import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {validatePolicy} from '../src/policy.js';
import {startHttpServer} from '../src/http.js';

const post=(base,token,body,session)=>fetch(`${base}/mcp`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...(session?{'mcp-session-id':session,'mcp-protocol-version':'2025-11-25'}:{})},body:JSON.stringify(body)});

test('HTTP workspace persists across grants and MCP reconnects but stays isolated between users',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-isolation-')),root=path.join(tmp,'root');fs.mkdirSync(root);const previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=path.join(tmp,'state');
 const app=await startHttpServer(validatePolicy({profile:'balanced',roots:[root],fs:{allowWrite:true},session:{isolateWorkspaces:true}}),{host:'127.0.0.1',port:0,admin:false,oauth:false});await once(app.server,'listening');
 t.after(async()=>{await app.close();fs.rmSync(tmp,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});
 const base=`http://127.0.0.1:${app.server.address().port}`;
 const grants=['grant-a','grant-b'].map((session,i)=>({token:`token-${i}-`+'x'.repeat(32),session,sub:'github:alice',login:'alice'}));
 const bob={token:'token-bob-'+'y'.repeat(32),session:'grant-bob',sub:'github:bob',login:'bob'};
 for(const grant of [...grants,bob])app.state.addGrant({access:grant.token,refresh:`refresh-${grant.session}-`+'z'.repeat(32),sub:grant.sub,login:grant.login,session:grant.session,clientId:'client'});
 const initialize=async(token,id)=>{const res=await post(base,token,{jsonrpc:'2.0',id,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}});assert.equal(res.status,200);return{token,sid:res.headers.get('mcp-session-id')};};
 const call=async(session,id,name,args)=>{const res=await post(base,session.token,{jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}},session.sid);assert.equal(res.status,200);return(await res.json()).result.content[0].text;};

 const aliceFirst=await initialize(grants[0].token,1);
 const wrote=await call(aliceFirst,2,'mizan_write',{path:'persist.txt',content:'same account, same workspace'});
 assert.match(wrote,/sha256/);
 const currentFirst=JSON.parse(await call(aliceFirst,3,'mizan_workspace',{action:'current'}));

 // A different OAuth grant and a new MCP session for the same account must
 // resolve to the same workspace and see the same file.
 const aliceSecond=await initialize(grants[1].token,4);
 const currentSecond=JSON.parse(await call(aliceSecond,5,'mizan_workspace',{action:'current'}));
 assert.equal(currentSecond.workspace_id,currentFirst.workspace_id);
 assert.match(await call(aliceSecond,6,'mizan_read',{path:'persist.txt'}),/same account, same workspace/);
 const directory=JSON.parse(await call(aliceSecond,7,'mizan_list',{path:'.'}));
 assert.ok(directory.some(item=>item.name==='persist.txt'&&item.type==='file'));
 const workspaces=JSON.parse(await call(aliceSecond,8,'mizan_workspace',{action:'list'}));
 assert.equal(workspaces.workspaces.length,1);
 assert.equal(workspaces.workspaces[0].files,1);

 // Reinitialize with the same grant to simulate a transport reconnect.
 const aliceReconnected=await initialize(grants[1].token,9);
 assert.notEqual(aliceReconnected.sid,aliceSecond.sid);
 assert.match(await call(aliceReconnected,10,'mizan_read',{path:'persist.txt'}),/same account, same workspace/);
 const reconnectedCurrent=JSON.parse(await call(aliceReconnected,11,'mizan_workspace',{action:'current'}));
 assert.equal(reconnectedCurrent.workspace_id,currentFirst.workspace_id);

 // Runtime state must survive DELETE/reinitialize while the OAuth grant remains active.
 const variable=JSON.parse(await call(aliceReconnected,12,'mizan_add_var',{name:'RECONNECT_VALUE',value:'kept'}));
 assert.equal(variable.name,'RECONNECT_VALUE');
 const input=JSON.parse(await call(aliceReconnected,13,'mizan_user_input',{title:'Reconnect input',kind:'string'}));
 const ask=JSON.parse(await call(aliceReconnected,14,'mizan_ask',{action:'create',question:'Reconnect question?',options:['yes','no'],allow_custom:false}));
 const share=JSON.parse(await call(aliceReconnected,15,'mizan_share',{action:'create',path:'persist.txt',ttl_minutes:5}));

 const deleted=await fetch(`${base}/mcp`,{method:'DELETE',headers:{authorization:`Bearer ${aliceReconnected.token}`,'mcp-session-id':aliceReconnected.sid}});
 assert.equal(deleted.status,204);
 const aliceAfterDelete=await initialize(grants[1].token,16);
 assert.notEqual(aliceAfterDelete.sid,aliceReconnected.sid);
 assert.ok(JSON.parse(await call(aliceAfterDelete,17,'mizan_list_vars',{})).includes('RECONNECT_VALUE'));

 const inputSubmitted=await fetch(input.url,{method:'POST',headers:{origin:base,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({field_value:'answer survived reconnect'})});
 assert.equal(inputSubmitted.status,200);
 const askSubmitted=await fetch(ask.url,{method:'POST',headers:{origin:base,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({selected:'yes'})});
 assert.equal(askSubmitted.status,200);
 const inputResult=JSON.parse(await call(aliceAfterDelete,18,'mizan_user_input',{action:'get',request_id:input.request_id}));
 assert.equal(inputResult.status,'ready');
 assert.equal(inputResult.value,'answer survived reconnect');
 const askResult=JSON.parse(await call(aliceAfterDelete,19,'mizan_ask',{action:'get',request_id:ask.request_id}));
 assert.equal(askResult.status,'ready');
 assert.deepEqual(askResult.selected,['yes']);

 const shares=JSON.parse(await call(aliceAfterDelete,20,'mizan_share',{action:'list'}));
 assert.ok(shares.shares.some(item=>item.id===share.id));
 const listedInputs=JSON.parse(await call(aliceAfterDelete,24,'mizan_user_input',{action:'list'}));
 assert.ok(listedInputs.requests.some(item=>item.request_id===input.request_id&&item.status==='ready'));
 const listedAsks=JSON.parse(await call(aliceAfterDelete,25,'mizan_ask',{action:'list'}));
 assert.ok(listedAsks.requests.some(item=>item.request_id===ask.request_id&&item.status==='ready'));
 const downloaded=await fetch(share.url);
 assert.equal(downloaded.status,200);
 assert.equal(await downloaded.text(),'same account, same workspace');

 // A different authenticated subject gets a separate, empty workspace.
 const bobSession=await initialize(bob.token,12);
 assert.match(await call(bobSession,13,'mizan_read',{path:'persist.txt'}),/not_found|does not exist/i);
 const bobWorkspaces=JSON.parse(await call(bobSession,14,'mizan_workspace',{action:'list'}));
 assert.equal(bobWorkspaces.workspaces.length,1);
 assert.equal(bobWorkspaces.workspaces[0].files,0);
 assert.notEqual(bobWorkspaces.workspaces[0].workspace_id,currentFirst.workspace_id);
 assert.deepEqual(JSON.parse(await call(bobSession,21,'mizan_list_vars',{})),[]);
 assert.deepEqual(JSON.parse(await call(bobSession,22,'mizan_user_input',{action:'list'})).requests,[]);
 assert.deepEqual(JSON.parse(await call(bobSession,23,'mizan_share',{action:'list'})).shares,[]);
});
