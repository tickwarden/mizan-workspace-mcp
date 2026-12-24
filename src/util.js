// Small helpers that several tools share.
import path from 'node:path';
import {compileGlob} from './glob.js';
import {isDeniedPath,isSensitivePath} from './paths.js';

export function utf8(buffer){const s=buffer.toString('utf8');if(!Buffer.from(s,'utf8').equals(buffer)||s.includes('\0'))throw new Error('binary_or_invalid_utf8');return s;}
export const isText=buffer=>{try{utf8(buffer);return true;}catch{return false;}};
/** Every line with its line break, so that joining them gives the text again. */
export const lines=text=>text.split(/(?<=\n)/);
export const stamp=ms=>new Date(ms).toISOString().slice(0,19)+'Z';
export const cut=(text,max)=>text.length>max?`${text.slice(0,max)}…`:text;
const UNITS={m:60_000,h:3_600_000,d:86_400_000};
/** A point in time: a date, or how long ago as in 30m, 2h, 7d. Returns milliseconds. */
export function since(value,name='since'){
 const ago=/^(\d{1,5})\s*([mhd])$/.exec(String(value).trim()),at=ago?Date.now()-Number(ago[1])*UNITS[ago[2]]:Date.parse(value);
 if(!Number.isFinite(at))throw new Error(`${name}_must_be_a_date_or_like_2h_or_7d`);return at;
}
/** Tells whether a path matches one of the patterns. One without a slash also applies to the name alone; a folder covers what is in it. */
export function nameFilter(patterns){
 const rules=(patterns??[]).map(pattern=>{if(!pattern||pattern.length>500)throw new Error('invalid_name_pattern');const plain=pattern.replace(/^\.?\/+/,'').replace(/\/+$/,'');return{plain:!plain.includes('/'),matches:compileGlob(plain,{ignoreCase:true})};});
 return relative=>rules.some(({plain,matches})=>{const parts=relative.split('/');return parts.some((part,i)=>matches(parts.slice(0,i+1).join('/'))||plain&&matches(part));});
}
/** Files that no tool shows. */
export const hidden=(policy,relative)=>relative.split('/').includes('.mizan-trash')||isSensitivePath(relative)||isDeniedPath(policy,relative,false);
/** "a (1).txt" and so on, until the name is free. */
export function freeName(file,taken){
 const{dir,name,ext}=path.parse(file);for(let i=1;i<1000;i++){const next=path.join(dir,`${name} (${i})${ext}`);if(!taken(next))return next;}
 throw new Error('no_free_name_found');
}
/** Only one of these arguments may be set. */
export function onlyOne(args,...names){const set=names.filter(name=>args[name]!==undefined&&args[name]!==false);if(set.length>1)throw new Error(`choose_one_of: ${set.join(', ')}`);return set[0];}
/** The lines around every place that has a text, with their numbers. */
export function around(all,find,context,max){
 if(!find)throw new Error('find_is_empty');const needle=find.toLowerCase(),hits=new Set();for(const[i,line]of all.entries())if(line.toLowerCase().includes(needle))hits.add(i);
 if(!hits.size)return`[no line has this text; there are ${all.length} lines]`;
 let text='',last=-1,used=0,next=null;for(const hit of hits){
  let block='';const from=Math.max(last+1,hit-context),to=Math.min(all.length-1,hit+context);if(from>last+1&&last>=0)block+='--\n';
  for(let i=from;i<=to;i++)block+=`${i+1}${hits.has(i)?':':'-'}${cut(all[i].replace(/\r?\n$/,''),400)}\n`;
  if(text&&text.length+block.length>max){next=hit+1;break;}text+=block;last=Math.max(last,to);used++;
 }
 return`${text}[${used} of ${hits.size} places${next?`; the next one is in line ${next}`:''}]`;
}
