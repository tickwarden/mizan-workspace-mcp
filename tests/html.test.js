import test from 'node:test';
import assert from 'node:assert/strict';
import {sanitizeFetchedHtml} from '../src/html.js';
import {validatePolicy} from '../src/policy.js';
import {ToolEngine} from '../src/tools.js';

const dangerous='<h1 onclick="run()">Hello</h1><script>alert(1)</script><form action="https://evil.example"><input value="x"></form><iframe src="https://evil.example"></iframe><img src="https://tracker.example/a.png" onerror="steal()"><a href="javascript:alert(1)">link</a><a href=javascript:alert(2)>unsafe</a><svg><script>alert(3)</script></svg><style>body{background:url(https://tracker.example/x)}</style><link rel="stylesheet" href="https://evil.example/x.css"><meta http-equiv="refresh" content="0;url=https://evil.example">';

test('best-effort HTML neutralization strips active tags, handlers, styles and external resource loads',()=>{
 const clean=sanitizeFetchedHtml(dangerous);
 assert.match(clean,/<h1>Hello<\/h1>/);
 assert.match(clean,/>link<\/a>/);
 for(const pattern of [/<script/i,/<form/i,/<iframe/i,/<style/i,/<link/i,/<meta/i,/onclick/i,/onerror/i,/javascript:/i,/tracker\.example/i,/evil\.example/i])assert.doesNotMatch(clean,pattern);
});

test('HTML fetch is advertised only when network is enabled and can be disabled by policy',()=>{
 const off=validatePolicy({roots:[process.cwd()]});
 const offEngine=new ToolEngine(off,null);
 assert.equal(offEngine.definitions().some(x=>x.name==='mizan_fetch_html'),false);
 const on=validatePolicy({profile:'balanced',roots:[process.cwd()],network:{enabled:true,allowDomains:['example.org']},tools:{disabled:['mizan_fetch_html']}});
 const onEngine=new ToolEngine(on,null);
 assert.equal(onEngine.definitions().some(x=>x.name==='mizan_fetch_html'),false);
 const enabled=validatePolicy({profile:'balanced',roots:[process.cwd()],network:{enabled:true,allowDomains:['example.org']}});
 assert.equal(new ToolEngine(enabled,null).definitions().some(x=>x.name==='mizan_fetch_html'),true);
});
