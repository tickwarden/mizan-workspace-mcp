import {parentPort,workerData} from 'node:worker_threads';
const rx=new RegExp(workerData.pattern,workerData.flags);
parentPort.on('message',({text,limit})=>{const rows=[],lines=text.split(/\r?\n/);for(let i=0;i<lines.length&&rows.length<limit;i++)if(rx.test(lines[i]))rows.push({line:i+1,text:lines[i].slice(0,500)});parentPort.postMessage(rows);});
parentPort.postMessage('ready');
