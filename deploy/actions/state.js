// AI-written (Claude). Carries accounts, client registrations, grants and files between runs, encrypted.
import fs from 'node:fs';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
const key=(password,salt)=>{
 if(!password||password.length<20)throw new Error('MIZAN_STATE_PASSWORD needs at least 20 characters');
 return crypto.scryptSync(password,salt,32);
};
const tar=(args,input)=>{
 const r=spawnSync('tar',args,{input,maxBuffer:256*1024*1024});
 if(r.status!==0)throw new Error(`tar failed: ${r.stderr}`);
 return r.stdout;
};
export function save(dir,file,password){
 const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(password,salt),iv);
 const body=Buffer.concat([cipher.update(tar(['-czf','-','--exclude=./state/bin','-C',dir,'.'])),cipher.final()]);
 fs.writeFileSync(file,Buffer.concat([salt,iv,cipher.getAuthTag(),body]),{mode:0o600});
}
export function restore(file,dir,password){
 const data=fs.readFileSync(file),decipher=crypto.createDecipheriv('aes-256-gcm',key(password,data.subarray(0,16)),data.subarray(16,28));
 decipher.setAuthTag(data.subarray(28,44));
 const plain=Buffer.concat([decipher.update(data.subarray(44)),decipher.final()]);
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 tar(['-xzf','-','-C',dir],plain);
}
if(import.meta.filename===process.argv[1]){
 const [action,from,to]=process.argv.slice(2),password=process.env.MIZAN_STATE_PASSWORD;
 if(action==='save')save(from,to,password);else if(action==='restore')restore(from,to,password);else throw new Error('usage: state.js save DIR FILE | restore FILE DIR');
}
