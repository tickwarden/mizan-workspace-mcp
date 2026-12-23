import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {AuditLog,verifyAudit} from '../src/audit.js';
import {ToolEngine} from '../src/tools.js';
import {validatePolicy} from '../src/policy.js';

const parsed=result=>JSON.parse(result.content[0].text);

test('audit export returns a fixed owner-scoped snapshot in verifiable base64 chunks',async t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-audit-export-')),root=path.join(tmp,'root');fs.mkdirSync(root);const previous=process.env.MIZAN_STATE_DIR;process.env.MIZAN_STATE_DIR=path.join(tmp,'state');t.after(()=>{fs.rmSync(tmp,{recursive:true,force:true});if(previous===undefined)delete process.env.MIZAN_STATE_DIR;else process.env.MIZAN_STATE_DIR=previous;});
 const audit=new AuditLog(path.join(tmp,'audit.jsonl'),{failClosed:true});for(let i=0;i<40;i++)audit.write({type:'test_event',index:i,detail:'bounded data '.repeat(8)});const engine=new ToolEngine(validatePolicy({profile:'balanced',roots:[root]}),audit,{owner:'github:audit-export'});
 const first=parsed(await engine.call('mizan_audit_export',{action:'start',chunk_bytes:1024}));assert.equal(first.offset,0);assert.equal(first.file_name,'mizan-audit.jsonl');const chunks=[Buffer.from(first.chunk_base64,'base64')];let cursor=first.next_offset,head=first.expected_head,turn=1;
 while(cursor!==null){const next=parsed(await engine.call('mizan_audit_export',{action:'chunk',snapshot:first.snapshot,offset:cursor,chunk_bytes:1024}));assert.equal(next.expected_head,head);assert.equal(next.offset,cursor);chunks.push(Buffer.from(next.chunk_base64,'base64'));cursor=next.next_offset;if(++turn>100)throw new Error('chunk loop did not terminate');}
 const bytes=Buffer.concat(chunks),text=bytes.toString('utf8'),verified=verifyAudit(text,head);assert.equal(verified.ok,true);assert.equal(verified.entries,first.entries);assert.ok(bytes.length>1024);
 const snapshots=parsed(await engine.call('mizan_audit_export',{action:'list'}));assert.ok(snapshots.snapshots.some(x=>x.snapshot===first.snapshot));const closed=parsed(await engine.call('mizan_audit_export',{action:'close',snapshot:first.snapshot}));assert.equal(closed.closed,true);const repeatedClose=parsed(await engine.call('mizan_audit_export',{action:'close',snapshot:first.snapshot}));assert.equal(repeatedClose.closed,false);assert.equal(repeatedClose.already_closed,true);assert.deepEqual(parsed(await engine.call('mizan_audit_export',{action:'list'})).snapshots,[]);const missing=await engine.call('mizan_audit_export',{action:'chunk',snapshot:first.snapshot,offset:0});assert.equal(missing.isError,true);
});
