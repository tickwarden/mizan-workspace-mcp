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

 // A different authenticated subject gets a separate, empty workspace.
 const bobSession=await initialize(bob.token,12);
 assert.match(await call(bobSession,13,'mizan_read',{path:'persist.txt'}),/not_found|does not exist/i);
 const bobWorkspaces=JSON.parse(await call(bobSession,14,'mizan_workspace',{action:'list'}));
 assert.equal(bobWorkspaces.workspaces.length,1);
 assert.equal(bobWorkspaces.workspaces[0].files,0);
 assert.notEqual(bobWorkspaces.workspaces[0].workspace_id,currentFirst.workspace_id);
});
