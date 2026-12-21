import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const cli=path.resolve('src/cli.js');
test('CLI rejects invalid commands and flags before any initialization side effect',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-cli-preflight-'));try{const config=path.join(dir,'config.json'),env={...process.env,MIZAN_CONFIG:config,MIZAN_ROOTS:dir};
  const invalidInit=spawnSync(process.execPath,[cli,'init','--unknown'],{encoding:'utf8',env,timeout:5000});assert.equal(invalidInit.status,2);assert.equal(fs.existsSync(config),false);
  const conflictingTransport=spawnSync(process.execPath,[cli,'serve','--http','--stdio'],{encoding:'utf8',env,timeout:5000});assert.equal(conflictingTransport.status,2);assert.equal(fs.existsSync(config),false);
  const invalidAudit=spawnSync(process.execPath,[cli,'audit','verify','missing.jsonl','--expect-head','bad'],{encoding:'utf8',env,timeout:5000});assert.equal(invalidAudit.status,2);assert.equal(fs.existsSync(config),false);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
