import {parentPort,workerData} from 'node:worker_threads';
const rx=new RegExp(workerData.pattern,workerData.flags);
const expand=(template,match)=>template.replace(/\$(\$|&|\d{1,2}|<([^>]*)>)/g,(all,key,name)=>key==='$'?'$':key==='&'?match[0]:name!==undefined?match.groups?.[name]??'':Number(key)>0&&Number(key)<match.length?match[Number(key)]??'':all);
/** Lines with a match, or with `template` every match and the text that takes its place. */
parentPort.on('message',({text,limit,template})=>{
 if(template!==undefined){const rows=[];for(const match of text.matchAll(rx)){rows.push({start:match.index,end:match.index+match[0].length,text:expand(template,match)});if(rows.length>=limit)break;}parentPort.postMessage(rows);return;}
 const rows=[],lines=text.split(/\r?\n/);for(let i=0;i<lines.length&&rows.length<limit;i++){const at=lines[i].search(rx);if(at>=0)rows.push({line:i+1,text:lines[i].slice(Math.max(0,at-60),at+140)});}parentPort.postMessage(rows);
});
parentPort.postMessage('ready');
