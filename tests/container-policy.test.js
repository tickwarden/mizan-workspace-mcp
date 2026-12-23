// AI-written tests (Claude). See CREDITS.md. Docker itself is not exercised.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {containerCommand} from '../src/container.js';
import {loosening} from '../src/policy-diff.js';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-box-'));

test('container command has no network and keeps values out of argv',()=>{
  const policy=validatePolicy({roots:[root],shell:{enabled:true,container:{enabled:true}}});
  const run=containerCommand(policy,{argv:['node','-v'],root,cwd:root,env:{PATH:'/bin',API_URL:'secret-value'},name:'mizan-x',uid:1000,gid:1000});
  assert.equal(run.args[run.args.indexOf('--network')+1],'none');
  assert.ok(run.args.some(x=>x.endsWith(',readonly')));
  assert.equal(run.args.join(' ').includes('secret-value'),false);
  assert.deepEqual(run.args.slice(-3),['node:22-alpine','node','-v']);
  assert.throws(()=>containerCommand(policy,{argv:['ls'],root,cwd:root,env:{DOCKER_HOST:'tcp://x'},name:'n'}),/not_allowed/);
  assert.throws(()=>validatePolicy({roots:[root],shell:{container:{image:'--privileged'}}}),/invalid/);
});

test('weaker policies are reported, stricter ones are not',()=>{
  const strict=validatePolicy({roots:[root]}),open=validatePolicy({roots:[root],fs:{allowWrite:true},shell:{enabled:true}});
  assert.ok(loosening(strict,open).includes('fs.allowWrite is turned on'));
  assert.deepEqual(loosening(open,strict),[]);
});
