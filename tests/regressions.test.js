// AI-written tests (Claude). See CREDITS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';
import {LocalAccounts} from '../src/accounts.js';
import {createMcpHandler,handleJsonRpc} from '../src/mcp.js';

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'mizan-reg-'));

test('editing keeps the file mode',{skip:process.platform==='win32'},async()=>{
  process.env.MIZAN_STATE_DIR=tmp();const root=tmp(),file=path.join(root,'run.sh');fs.writeFileSync(file,'echo a\n');fs.chmodSync(file,0o755);
  const engine=new ToolEngine(validatePolicy({roots:[root],fs:{allowWrite:true}}),null);
  await engine.call('mizan_edit',{edits:[{path:'run.sh',old_str:'a',new_str:'b'}]});
  assert.equal(fs.statSync(file).mode&0o777,0o755);
});

test('**/ matches files at the root and * stays inside one directory',async()=>{
  process.env.MIZAN_STATE_DIR=tmp();const root=tmp();fs.mkdirSync(path.join(root,'src','deep'),{recursive:true});
  for(const f of ['top.js','src/a.js','src/deep/b.js'])fs.writeFileSync(path.join(root,f),'x');
  const engine=new ToolEngine(validatePolicy({roots:[root]}),null);
  const glob=async pattern=>JSON.parse((await engine.call('mizan_glob',{pattern})).content[0].text).results.sort();
  assert.deepEqual(await glob('**/*.js'),['src/a.js','src/deep/b.js','top.js']);
  assert.deepEqual(await glob('src/*.js'),['src/a.js']);
});

test('parallel wrong passwords still lock the account',async()=>{
  const accounts=new LocalAccounts(tmp());await accounts.create('ada','long-enough-pass-42');
  await Promise.all(Array.from({length:8},()=>accounts.verify('ada','wrong')));
  assert.equal(await accounts.verify('ada','long-enough-pass-42'),false);
});

test('notifications get no response',async()=>{
  const handle=createMcpHandler({});
  assert.equal(await handle({jsonrpc:'2.0',method:'notifications/progress',params:{}}),null);
  assert.equal(await handleJsonRpc({},[{jsonrpc:'2.0',method:'notifications/initialized'}]),null);
});
