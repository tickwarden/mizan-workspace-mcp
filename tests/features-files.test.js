// Every option that 0.11.0 added to the tools for files, at least once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {sha256} from '../src/paths.js';
import {bench,DAY} from './helpers.js';

const old=days=>new Date(Date.now()-days*DAY);

test('mizan_list: depth, details, sort, pattern, type, respect_gitignore',async t=>{
 const b=bench(t);b.put('a/b/c/deep.txt','x');b.put('big.txt','x'.repeat(500),old(9));b.put('small.md','x');b.put('skip.log','x');b.put('.gitignore','*.log\n');
 assert.deepEqual((await b.use('list')).entries,['.gitignore','a/','big.txt','skip.log','small.md']);
 assert.deepEqual((await b.use('list',{depth:3,type:'folder'})).entries,['a/','a/b/','a/b/c/']);assert.deepEqual((await b.use('list',{path:'a',depth:3})).entries,['b/','b/c/','b/c/deep.txt']);
 const rows=(await b.use('list',{details:true,sort:'size',type:'file'})).entries;assert.deepEqual([rows[0].name,rows[0].bytes],['big.txt',500]);assert.match(rows[0].modified,/^\d{4}-.*Z$/);
 assert.equal((await b.use('list',{sort:'newest',type:'file'})).entries.at(-1),'big.txt');
 assert.deepEqual((await b.use('list',{pattern:'*.txt',depth:9})).entries,['a/b/c/deep.txt','big.txt']);assert.equal((await b.use('list',{respect_gitignore:true})).entries.includes('skip.log'),false);
 await b.fails('list',{path:'big.txt'},/not_a_directory/);
});
test('mizan_read: paths, tail, find with context, numbers, encoding, info',async t=>{
 const b=bench(t);b.put('n.txt',Array.from({length:50},(_,i)=>`line ${i+1}`).join('\n')+'\n');b.put('b.bin',Buffer.from([0,255,1]));b.put('l.txt',Buffer.from([0xfc,0x0a]));b.put('u.txt',Buffer.from('\ufeffmerhaba','utf16le'));
 const both=await b.use('read',{paths:['n.txt','none.txt'],start_line:1,end_line:1});assert.match(both,/=== n\.txt ===\nline 1\n[\s\S]*sha256=[\s\S]*=== none\.txt ===\nERROR: /);
 assert.match(await b.use('read',{path:'n.txt',tail:2}),/^line 49\nline 50\n[\s\S]*\[sha256=[a-f0-9]{64}\]$/);
 assert.match(await b.use('read',{path:'n.txt',find:'LINE 25',context:1}),/^24-line 24\n25:line 25\n26-line 26\n\[1 of 1 places\]\n\[sha256=/);assert.match(await b.use('read',{path:'n.txt',find:'zzz'}),/no line has this text; there are 50/);
 assert.match(await b.use('read',{path:'n.txt',start_line:9,end_line:10,numbers:true}),/^\s*9\S*\s*line 9\n\s*10\S*\s*line 10/);
 assert.match(await b.use('read',{path:'b.bin',encoding:'hex'}),/^00ff01\n/);assert.match(await b.use('read',{path:'b.bin',encoding:'base64'}),/^AP8B\n/);assert.match(await b.use('read',{path:'l.txt',encoding:'latin1'}),/^ü\n/);assert.match(await b.use('read',{path:'u.txt',encoding:'utf16le'}),/^merhaba\n/);
 const info=await b.use('read',{path:'n.txt',info:true});assert.deepEqual([info.lines,info.text,info.sha256],[50,true,sha256(fs.readFileSync(b.at('n.txt')))]);assert.equal((await b.use('read',{path:'b.bin',info:true})).text,false);
});
test('mizan_write: append, insert_line, encoding, executable, skip_existing, dry_run',async t=>{
 const b=bench(t);await b.use('write',{path:'a.txt',content:'one\n',dry_run:true});assert.equal(b.has('a.txt'),false);await b.use('write',{path:'a.txt',content:'one\n',append:true});await b.use('write',{path:'a.txt',content:'three\n',append:true});
 await b.use('write',{path:'a.txt',content:'two',insert_line:2});await b.use('write',{path:'a.txt',content:'four',insert_line:4});assert.equal(b.text('a.txt'),'one\ntwo\nthree\nfour\n');await b.fails('write',{path:'a.txt',content:'x',insert_line:9},/insert_line_out_of_range: the file has 4/);
 await b.use('write',{path:'b.bin',content:'AP8B',encoding:'base64'});assert.deepEqual([...fs.readFileSync(b.at('b.bin'))],[0,255,1]);await b.fails('write',{path:'c.bin',content:'a?',encoding:'base64'},/invalid_base64/);
 await b.use('write',{path:'run.sh',content:'#!/bin/sh\n',executable:true});assert.equal(fs.statSync(b.at('run.sh')).mode&0o100,0o100);
 assert.equal((await b.use('write',{path:'a.txt',content:'new',skip_existing:true})).skipped,true);assert.match(b.text('a.txt'),/^one/);
 await b.fails('write',{path:'a.txt',content:'x',append:true,overwrite:true},/choose_one_of/);await b.fails('write',{path:'a.txt',content:'x'},/already_exists/);await b.fails('write',{path:'k.txt',content:`gh${'p_'}${'a1B2'.repeat(9)}`,append:true},/possible_secret/);
});
test('mizan_transfer_file: pattern, newest, source_hash, rename_existing, skip_same, dry_run',async t=>{
 const source=fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR||'/tmp','mizan-source-')));t.after(()=>fs.rmSync(source,{recursive:true,force:true}));fs.mkdirSync(path.join(source,'x'));fs.writeFileSync(path.join(source,'a.csv'),'1');fs.writeFileSync(path.join(source,'x','b.csv'),'2');fs.writeFileSync(path.join(source,'c.txt'),'3');fs.utimesSync(path.join(source,'a.csv'),old(3),old(3));
 const b=bench(t,{transfer:{sources:[source]}});assert.deepEqual((await b.use('transfer_file',{action:'sources',pattern:'*.txt'})).sources[0].files.map(x=>x.path),['c.txt']);
 assert.equal((await b.use('transfer_file',{pattern:'*.csv',dest_path:'in',dry_run:true})).files.length,2);assert.equal(b.has('in'),false);await b.use('transfer_file',{pattern:'*.csv',dest_path:'in'});assert.equal(b.text('in/x/b.csv'),'2');
 assert.deepEqual((await b.use('transfer_file',{pattern:'*.csv',newest:true,dest_path:'new'})).files.map(x=>x.path),['new/x/b.csv']);
 await b.fails('transfer_file',{source_path:'c.txt',dest_path:'c.txt',source_hash:'0'.repeat(64)},/source_hash_mismatch/);await b.use('transfer_file',{source_path:'c.txt',dest_path:'c.txt',source_hash:sha256(Buffer.from('3'))});
 assert.equal((await b.use('transfer_file',{source_path:'c.txt',dest_path:'c.txt',skip_same:true})).copied,false);assert.equal((await b.use('transfer_file',{source_path:'c.txt',dest_path:'c.txt',rename_existing:true})).path,'c (1).txt');
 await b.fails('transfer_file',{source_path:'c.txt',dest_path:'c.txt'},/destination_exists/);
});
test('mizan_edit: regex, ignore_space, occurrence, place, line numbers, show; several edits of one file in order',async t=>{
 const b=bench(t);b.put('a.txt','one\ntwo\ntwo\nfour\n');const hash=()=>sha256(fs.readFileSync(b.at('a.txt')));
 await b.fails('edit',{edits:[{path:'a.txt',old_str:'two',new_str:'x'}]},/old_text_ambiguous: 2 matches, in lines 2, 3/);await b.use('edit',{edits:[{path:'a.txt',old_str:'two',new_str:'2',occurrence:2}]});assert.equal(b.text('a.txt'),'one\ntwo\n2\nfour\n');
 await b.use('edit',{edits:[{path:'a.txt',old_str:'^(\\w)(\\w+)$',new_str:'$2-$1',regex:true,replace_all:true}]});assert.equal(b.text('a.txt'),'ne-o\nwo-t\n2\nour-f\n');
 await b.use('edit',{edits:[{path:'a.txt',old_str:'ne-o   wo-t',new_str:'A\nB',ignore_space:true},{path:'a.txt',old_str:'B',new_str:'C'}]});assert.equal(b.text('a.txt'),'A\nC\n2\nour-f\n');
 await b.use('edit',{edits:[{path:'a.txt',old_str:'2\n',new_str:'before\n',place:'before'},{path:'a.txt',old_str:'2\n',new_str:'after\n',place:'after'}]});assert.equal(b.text('a.txt'),'A\nC\nbefore\n2\nafter\nour-f\n');
 await b.fails('edit',{edits:[{path:'a.txt',start_line:1,new_str:'x'}]},/if_hash_required/);const shown=await b.use('edit',{show:true,edits:[{path:'a.txt',start_line:1,end_line:2,new_str:'top',if_hash:hash()}]});assert.match(shown.diff,/@@ a\.txt:1 @@\n-A\n-C\n\+top/);assert.equal(b.text('a.txt'),'top\nbefore\n2\nafter\nour-f\n');
 assert.match((await b.use('edit',{dry_run:true,edits:[{path:'a.txt',old_str:'top',new_str:'x'}]})).diff,/\+x/);assert.match(b.text('a.txt'),/^top/);await b.fails('edit',{edits:[{path:'a.txt',old_str:'top',new_str:'x'},{path:'a.txt',old_str:'zz',new_str:''}]},/old_text_not_found \(edits\[1\], a\.txt\)/);assert.match(b.text('a.txt'),/^top/);
});
test('mizan_mkdir: paths, unique, like, gitkeep, must_be_new, dry_run; undo removes them again',async t=>{
 const b=bench(t);assert.equal((await b.use('mkdir',{path:'x/y',dry_run:true})).would_create,'x/y');assert.equal(b.has('x'),false);await b.use('mkdir',{paths:['x/y','z']});assert.ok(b.has('x/y')&&b.has('z'));
 const made=(await b.use('mkdir',{path:'run',unique:true})).created;assert.match(made,/^run-[a-f0-9]{8}$/);await b.fails('mkdir',{path:'z',must_be_new:true},/already_exists: z/);
 await b.use('mkdir',{path:'copy',like:'x',gitkeep:true});assert.ok(b.has('copy/y/.gitkeep'));assert.equal(b.has('copy/.gitkeep'),false);await b.use('undo');assert.equal(b.has('copy'),false);await b.use('undo');assert.equal(b.has(made),false);
});
test('mizan_move: moves, copy, mkdirp, overwrite, rename_existing, dry_run',async t=>{
 const b=bench(t);b.put('a.txt','a');b.put('b.txt','b');b.put('d/e.txt','e');assert.equal((await b.use('move',{from:'a.txt',to:'n/a.txt',mkdirp:true,dry_run:true})).dry_run,true);assert.ok(b.has('a.txt'));await b.fails('move',{from:'a.txt',to:'n/a.txt'},/folder_not_found/);
 await b.use('move',{from:'a.txt',to:'n/a.txt',mkdirp:true});assert.equal(b.text('n/a.txt'),'a');await b.use('move',{from:'d',to:'d2',copy:true});assert.equal(b.text('d2/e.txt')+b.text('d/e.txt'),'ee');
 await b.fails('move',{from:'b.txt',to:'d/e.txt'},/destination_exists/);assert.equal((await b.use('move',{from:'b.txt',to:'d/e.txt',rename_existing:true})).to,'d/e (1).txt');await b.use('move',{from:'d/e (1).txt',to:'d/e.txt',overwrite:true});assert.equal(b.text('d/e.txt'),'b');assert.equal((await b.use('trash_list')).entries[0].original,'d/e.txt');
 await b.use('undo');assert.equal(b.text('d/e.txt'),'e');assert.equal((await b.use('move',{moves:[{from:'d/e.txt',to:'1.txt'},{from:'d2/e.txt',to:'2.txt'}]})).moved.length,2);assert.ok(b.has('1.txt')&&b.has('2.txt'));await b.fails('move',{moves:[{from:'1.txt',to:'3.txt'},{from:'2.txt',to:'3.txt'}]},/destination_exists/);
});
test('mizan_trash: paths, pattern, older_than_days, if_hash, note, dry_run',async t=>{
 const b=bench(t);for(const name of ['1.tmp','2.tmp','d/3.tmp','keep.txt','4.txt'])b.put(name,name);b.put('old.log','x',old(30));b.put('new.log','x');
 assert.deepEqual((await b.use('trash',{pattern:'*.tmp',dry_run:true})).would_trash.sort(),['1.tmp','2.tmp','d/3.tmp']);assert.equal((await b.use('trash',{pattern:'*.tmp',note:'cleaning up'})).trashed.length,3);assert.equal((await b.use('trash_list')).entries[0].note,'cleaning up');
 assert.deepEqual((await b.use('trash',{pattern:'*.log',older_than_days:7})).trashed.map(x=>x.path),['old.log']);await b.fails('trash',{path:'4.txt',if_hash:'0'.repeat(64)},/hash_mismatch/);await b.use('trash',{path:'4.txt',if_hash:sha256(Buffer.from('4.txt'))});
 await b.use('trash',{paths:['keep.txt','new.log']});assert.equal(b.has('keep.txt'),false);await b.use('undo');assert.ok(b.has('keep.txt')&&b.has('new.log'));
});
test('mizan_trash_list: query, type, since, sort, sizes, peek; mizan_restore: ids, path, latest, to, overwrite, dry_run',async t=>{
 const b=bench(t);b.put('dir/in.txt','inside');b.put('a.txt','aaaa');b.put('b.txt','b');const ids={};for(const name of ['dir','a.txt','b.txt'])ids[name]=(await b.use('trash',{path:name})).id;
 const names=async args=>(await b.use('trash_list',args)).entries.map(x=>x.original);assert.deepEqual(await names({query:'a.t'}),['a.txt']);assert.deepEqual(await names({type:'folder'}),['dir']);assert.deepEqual(await names({since:'1h'}),['b.txt','a.txt','dir']);assert.deepEqual(await names({since:new Date(Date.now()+DAY).toISOString()}),[]);assert.deepEqual(await names({sort:'name'}),['a.txt','b.txt','dir']);
 assert.equal((await b.use('trash_list',{sizes:true,sort:'size'})).entries[0].bytes,6);assert.equal((await b.use('trash_list',{peek:ids['a.txt']})).text,'aaaa');assert.deepEqual((await b.use('trash_list',{peek:ids.dir})).entries,['in.txt']);
 assert.deepEqual((await b.use('restore',{latest:true,dry_run:true})).would_restore,[{restored:'b.txt',id:ids['b.txt']}]);await b.use('restore',{latest:true});assert.equal(b.text('b.txt'),'b');await b.use('restore',{path:'a.txt',to:'c.txt'});assert.equal(b.text('c.txt'),'aaaa');
 b.put('dir','a file');await b.fails('restore',{id:ids.dir},/restore_destination_exists/);await b.use('restore',{id:ids.dir,overwrite:true});assert.equal(b.text('dir/in.txt'),'inside');await b.use('undo');assert.equal(b.text('dir'),'a file');
 const again=[];for(const name of ['b.txt','c.txt'])again.push((await b.use('trash',{path:name})).id);assert.equal((await b.use('restore',{ids:again})).restored.length,2);assert.ok(b.has('c.txt'));
});
test('mizan_empty_trash: ids, query, older_than_days, keep_last, list, all_roots',async t=>{
 const b=bench(t);const ids=[];for(const name of ['a.txt','b.log','c.log','d.txt']){b.put(name,name);ids.push((await b.use('trash',{path:name})).id);}
 const preview=await b.use('empty_trash',{list:true});assert.equal(preview.items,4);assert.equal(preview.entries.length,4);assert.equal((await b.use('empty_trash',{older_than_days:1,confirm:true})).items,0);
 assert.equal((await b.use('empty_trash',{ids:[ids[0]],confirm:true})).items,1);assert.equal((await b.use('empty_trash',{query:'.LOG',keep_last:2,confirm:true})).items,1);assert.deepEqual((await b.use('trash_list')).entries.map(x=>x.original),['d.txt','c.log']);
 assert.equal((await b.use('empty_trash',{all_roots:true,confirm:true})).roots[0].items,2);await b.fails('restore',{id:ids[3]},/trash_entry_not_found/);
});
test('mizan_undo: steps, path, since, redo, list, dry_run',async t=>{
 const b=bench(t);for(const name of ['a','b','c'])await b.use('write',{path:name,content:name});assert.deepEqual((await b.use('undo',{list:true})).steps.map(x=>x.changes[0]),['write c','write b','write a']);
 assert.equal((await b.use('undo',{steps:2,dry_run:true})).would_undo.length,2);assert.ok(b.has('c'));await b.use('undo',{path:'a'});assert.deepEqual([b.has('a'),b.has('b'),b.has('c')],[false,true,true]);
 assert.equal((await b.use('undo',{steps:2})).undone,true);assert.equal(b.has('b')||b.has('c'),false);await b.use('undo',{redo:true,steps:2});assert.ok(b.has('b')&&b.has('c'));assert.equal((await b.use('undo',{since:'5m'})).undone,true);assert.equal(b.has('b')||b.has('c'),false);
 assert.equal((await b.use('undo')).reason,'empty_journal');await b.use('write',{path:'n',content:'n'});assert.equal((await b.use('undo',{redo:true})).reason,'empty_journal');
});
test('mizan_glob: exclude, sort, details, count, larger_than, newer_than_hours',async t=>{
 const b=bench(t);b.put('src/a.js','x'.repeat(300));b.put('src/b.js','x');b.put('lib/c.js','xx',old(5));b.put('src/d.css','x');
 assert.deepEqual((await b.use('glob',{pattern:'*.js',exclude:['lib']})).results,['src/a.js','src/b.js']);assert.equal((await b.use('glob',{pattern:'*.js',sort:'size'})).results[0],'src/a.js');assert.equal((await b.use('glob',{pattern:'*.js',details:true})).results[1].bytes,300);
 const counted=await b.use('glob',{pattern:'**',count:true});assert.deepEqual([counted.files,counted.folders,counted.types['.js']],[4,2,3]);assert.deepEqual((await b.use('glob',{pattern:'*',larger_than:100})).results,['src/a.js']);assert.equal((await b.use('glob',{pattern:'*.js',newer_than_hours:1})).results.includes('lib/c.js'),false);
});
test('mizan_search: glob, exclude, context, files_only, count, whole_word',async t=>{
 const b=bench(t);b.put('a.js','up\nconst cat=1;\ndown\ncategory\n');b.put('b.md','cat\n');b.put('v/c.js','cat\n');
 assert.deepEqual((await b.use('search',{pattern:'cat',glob:'*.js',files_only:true})).files,['a.js','v/c.js']);assert.deepEqual((await b.use('search',{pattern:'cat',exclude:['v','*.md'],count:true})),{counts:[{path:'a.js',lines:2}],total:2,partial:false});
 const [hit]=(await b.use('search',{pattern:'cat=1',context:1})).matches;assert.deepEqual([hit.line,hit.before,hit.after],[2,['up'],['down']]);assert.equal((await b.use('search',{pattern:'cat',whole_word:true,glob:'a.js'})).matches.length,1);
});
test('denied files stay out of moves, edits, previews, the trash, copies and searches',async t=>{
 const b=bench(t,{fs:{allowWrite:true,denyRead:['secret.txt']}});b.put('secret.txt','TOP value\n');b.put('d/secret.txt','x');
 await b.fails('move',{from:'secret.txt',to:'open.txt'},/denied/);await b.fails('move',{from:'secret.txt',to:'open.txt',copy:true},/denied/);await b.fails('edit',{dry_run:true,edits:[{path:'secret.txt',old_str:'TOP',new_str:'x'}]},/denied/);await b.fails('trash',{path:'secret.txt'},/denied/);await b.fails('write',{path:'secret.txt',content:'x',append:true},/denied/);
 assert.equal((await b.use('search',{pattern:'TOP'})).matches.length,0);assert.equal((await b.use('list')).entries.includes('secret.txt'),false);
});
