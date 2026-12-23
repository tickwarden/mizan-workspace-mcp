import {parentPort,workerData} from 'node:worker_threads';
const rx=new RegExp(workerData.pattern,workerData.flags);
parentPort.on('message',({text,limit})=>{const rows=[],lines=text.split(/\r?\n/);for(let i=0;i<lines.length&&rows.length<limit;i++){const at=lines[i].search(rx);if(at>=0)rows.push({line:i+1,text:lines[i].slice(Math.max(0,at-60),at+140)});}parentPort.postMessage(rows);});
parentPort.postMessage('ready');
