// AI-assisted test (Claude). See CREDITS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {pinnedLookup} from '../src/net-safe.js';

test('a socket connects through the pinned lookup on this Node version',async()=>{
  const server=net.createServer(socket=>socket.end('ok'));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{
    const text=await new Promise((resolve,reject)=>{let data='';net.connect({host:'pinned.invalid',port:server.address().port,autoSelectFamily:true,lookup:pinnedLookup({address:'127.0.0.1',family:4})}).on('data',c=>data+=c).on('end',()=>resolve(data)).on('error',reject);});
    assert.equal(text,'ok');
  }finally{server.close();}
});
