// AI-written (Claude): HTTPS egress for the container shell, ported from hardtools workspace-egress.
// The container has no network. Its only way out is this CONNECT proxy on a private Unix socket.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {resolvePublic,domainAllowed} from './net-safe.js';

const MAX_BYTES=1024*1024*1024,IDLE_MS=120_000;

/** Returns the pinned public address for "host:443", or throws. */
export async function egressPeer(policy,authority,resolve=resolvePublic){
 const match=/^([a-z0-9.-]{1,253}):443$/i.exec(String(authority));if(!match)throw new Error('egress_denied');
 const host=match[1].toLowerCase().replace(/\.$/,'');
 if(net.isIP(host)||!domainAllowed(host,policy.network.allowDomains)||domainAllowed(host,policy.network.denyDomains))throw new Error('egress_denied');
 const addresses=await resolve(host),own=new Set(Object.values(os.networkInterfaces()).flat().map(x=>x?.address));
 if(addresses.some(x=>own.has(x.address)))throw new Error('egress_denied'); // this server's own public address
 return addresses[0].address;
}

export async function openEgress(policy,{onConnect}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mizan-egress-')),socketPath=path.join(dir,'proxy.sock');
 const peers=new Set();let remaining=MAX_BYTES,closed=false;
 const track=s=>{peers.add(s);s.once('close',()=>peers.delete(s));s.on('error',()=>s.destroy());s.setTimeout(IDLE_MS,()=>s.destroy());};
 const charge=chunk=>{remaining-=chunk.length;if(remaining<0)for(const s of peers)s.destroy();};
 const server=http.createServer({maxHeaderSize:4096},(_req,res)=>{res.writeHead(405,{connection:'close'});res.end();});
 server.maxConnections=16;server.on('connection',track);
 server.on('connect',async(req,client,head)=>{
  try{
   const address=await egressPeer(policy,req.url);if(closed||client.destroyed)return client.destroy();
   onConnect?.(req.url);
   const upstream=net.connect({host:address,port:443});track(upstream);
   client.once('close',()=>upstream.destroy());upstream.once('close',()=>client.destroy());
   upstream.once('connect',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length){charge(head);upstream.write(head);}client.on('data',charge);upstream.on('data',charge);client.pipe(upstream);upstream.pipe(client);});
  }catch{client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');}
 });
 const close=()=>{if(closed)return;closed=true;for(const s of peers)s.destroy();server.close();fs.rmSync(dir,{recursive:true,force:true});};
 try{await new Promise((ok,fail)=>{server.once('error',fail);server.listen(socketPath,ok);});fs.chmodSync(socketPath,0o600);}catch(error){close();throw error;}
 return{socketPath,close};
}
