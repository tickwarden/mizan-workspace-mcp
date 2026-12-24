// TOOLS.md names every tool, and only options that the tool has.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {toolDefinitions} from '../src/definitions.js';

test('TOOLS.md and the tools agree',()=>{
 const rows=new Map([...fs.readFileSync(new URL('../TOOLS.md',import.meta.url),'utf8').matchAll(/^\| `(mizan_\w+)` \| (.*) \|$/gm)].map(x=>[x[1],x[2]]));
 for(const {name,inputSchema} of toolDefinitions()){
  const properties={...inputSchema.properties.edits?.items.properties,...inputSchema.properties};
  assert.ok(rows.has(name),name);const parts=rows.get(name).split(' · '),shown=[...rows.get(name).matchAll(/`([^`]+)`/g)].map(x=>x[1]);
  assert.ok(parts.length>=6||name==='mizan_status',`${name}: ${parts.length} options`);assert.equal(shown.length>=6,true,name);
  for(const part of parts){const first=/^`([^`]+)`/.exec(part)[1],action=/^action: (\w+)$/.exec(first)?.[1];if(action)assert.ok(properties.action.enum.includes(action),`${name} ${first}`);else assert.ok(properties[first],`${name} ${first}`);}
 }
 assert.equal(rows.size,toolDefinitions().length);
});
