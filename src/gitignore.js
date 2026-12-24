import fs from 'node:fs';
import path from 'node:path';
import {compileGlob} from './glob.js';

const MAX_IGNORE_BYTES=256*1024,BUDGET_MS=3000;

/** One .gitignore file. A line that makes no sense matches nothing; the others stay in force. */
function parse(text,base){
 const rules=[];
 for(let line of text.split(/\r?\n/)){
  if(!line||line.startsWith('#'))continue;
  const negated=line.startsWith('!');if(negated)line=line.slice(1);
  let end=line.length;while(end&&/\s/.test(line[end-1])&&line[end-2]!=='\\')end--;line=line.slice(0,end);
  const directoryOnly=line.endsWith('/');if(directoryOnly)line=line.replace(/\/+$/,'');
  // A slash at the start or in the middle ties the pattern to this folder, otherwise it applies to names below it.
  const anchored=line.includes('/');line=line.replace(/^\/+/,'');
  if(line)rules.push({base,negated,directoryOnly,anchored,matches:compileGlob(line,{classes:true})});
 }
 return rules;
}
function readIgnoreFile(dir){
 let fd;
 try{fd=fs.openSync(path.join(dir,'.gitignore'),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));const st=fs.fstatSync(fd);return st.isFile()&&st.nlink===1&&st.size<=MAX_IGNORE_BYTES?parse(fs.readFileSync(fd,'utf8'),dir):[];}
 catch{return[];}finally{if(fd!==undefined)fs.closeSync(fd);}
}
/** The last matching rule decides. Parents need no check here: the walk does not enter an ignored folder. */
function isIgnored(file,directory,rules){
 const relative=new Map();
 for(let i=rules.length-1;i>=0;i--){
  const rule=rules[i];if(rule.directoryOnly&&!directory)continue;
  if(!relative.has(rule.base))relative.set(rule.base,path.relative(rule.base,file).split(path.sep).join('/'));
  if(rule.matches(rule.anchored?relative.get(rule.base):path.basename(file)))return!rule.negated;
 }
 return false;
}
/**
 * Files and folders below `base`, at most `depth` levels down and without following symlinks. `skip(file)` leaves entries
 * out before they count towards `max`, so that a large .git folder does not use up the budget of a search.
 */
export function walkWorkspace(root,base,max=5000,{respectGitignore=true,skip=()=>false,depth=Infinity}={}){
 const folders=new Set();if(fs.lstatSync(base,{throwIfNoEntry:false})?.isFile())return{items:skip(base)?[]:[base],folders,partial:false};
 const items=[],deadline=Date.now()+BUDGET_MS;let rules=[],visited=0;
 if(respectGitignore){
  let dir=root;for(const part of path.relative(root,base).split(path.sep).filter(Boolean)){rules=[...rules,...readIgnoreFile(dir)];dir=path.join(dir,part);if(isIgnored(dir,true,rules))return{items,folders,partial:false};}
 }
 const stack=[{dir:base,rules,level:1}];
 while(stack.length){
  const frame=stack.pop();let entries;
  try{const st=fs.lstatSync(frame.dir);if(!st.isDirectory())continue;entries=fs.readdirSync(frame.dir,{withFileTypes:true});}catch{continue;}
  const local=respectGitignore?[...frame.rules,...readIgnoreFile(frame.dir)]:[];
  for(const entry of entries){
   const directory=entry.isDirectory(),file=path.join(frame.dir,entry.name);if(!directory&&!entry.isFile()||skip(file))continue;
   if(++visited>max||visited%64===0&&Date.now()>deadline)return{items,folders,partial:true};
   if(local.length&&isIgnored(file,directory,local))continue;
   items.push(file);if(directory){folders.add(file);if(frame.level<depth)stack.push({dir:file,rules:local,level:frame.level+1});}
  }
 }
 return{items,folders,partial:false};
}
