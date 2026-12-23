// AI-written tests (Claude). See CREDITS.md. Docker and real network access are not exercised.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {egressPeer,openEgress} from '../src/egress.js';
import {containerCommand} from '../src/container.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-egress-test-'));
const make=()=>validatePolicy({roots:[root],shell:{enabled:true,container:{enabled:true,https:true}},network:{enabled:true,allowDomains:['registry.npmjs.org']}});
const resolve=async()=>[{address:'104.16.0.1',family:4}];

test('only allowlisted names on port 443 are reachable',async()=>{
  const policy=make();
  assert.equal(await egressPeer(policy,'registry.npmjs.org:443',resolve),'104.16.0.1');
  for(const target of ['evil.example:443','registry.npmjs.org:80','127.0.0.1:443','registry.npmjs.org.evil.example:443'])
    await assert.rejects(egressPeer(policy,target,resolve),/egress_denied/,target);
  assert.throws(()=>validatePolicy({roots:[root],shell:{container:{enabled:true,https:true}}}),/requires/);
});

test('the socket refuses other hosts and disappears on close',{skip:process.platform==='win32'},async()=>{
  const lease=await openEgress(make());
  const status=await new Promise((ok,fail)=>{const req=http.request({socketPath:lease.socketPath,method:'CONNECT',path:'evil.example:443'});req.on('connect',(res,socket)=>{socket.destroy();ok(res.statusCode);});req.on('error',fail);req.end();});
  assert.equal(status,403);
  lease.close();assert.equal(fs.existsSync(lease.socketPath),false);
});

test('the bridge wraps the command only when a socket is given',()=>{
  const policy=make(),base={argv:['npm','ci'],root,cwd:root,env:{},name:'x',uid:1,gid:1};
  assert.deepEqual(containerCommand(policy,{...base,socketPath:'/tmp/p.sock'}).args.slice(-4),['node','/runtime/bridge.cjs','npm','ci']);
  assert.deepEqual(containerCommand(policy,base).args.slice(-3),['node:22-alpine','npm','ci']);
});
