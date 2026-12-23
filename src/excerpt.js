// Everything a tool returns is read by the model again on every later turn and counts against the user's plan.

/** Rows from `offset` on, as many as fit into `max` characters. `rest` says how to get the others. */
export function page(rows,{offset=0,max=8000}={}){
 const shown=[];let size=0;
 for(let i=offset;i<rows.length;i++){size+=JSON.stringify(rows[i]).length+1;if(size>max&&shown.length)break;shown.push(rows[i]);}
 const next=offset+shown.length;
 return{shown,rest:next<rows.length?{total:rows.length,next_offset:next}:{}};
}

/** The part of a text from `start` on, at most `room` characters long as JSON. `next_index` is missing at the end. */
export function slice(text,start,max,room=Infinity){
 let part=text.slice(start,start+max);
 for(let size;(size=JSON.stringify(part).length-2)>room;)part=part.slice(0,Math.floor(part.length*room/size));
 const next=start+part.length;return{part,...(next<text.length?{next_index:next,total_chars:text.length}:{})};
}

// The longest secret of a form. One that is cut in half is no longer recognised, so this much next to a gap stays hidden.
const SECRET=8192;
/** Collects the output of a program and keeps its beginning and its end: errors are usually at the end. */
export class Output{
 constructor(limit){this.keep=4*(limit+SECRET);this.head=[];this.tail=[];this.headSize=0;this.tailSize=0;this.total=0;}
 push(bytes){
  this.total+=bytes.length;const first=bytes.subarray(0,this.keep-this.headSize);if(first.length){this.head.push(first);this.headSize+=first.length;}
  const rest=bytes.subarray(first.length);if(!rest.length)return;
  this.tail.push(rest);this.tailSize+=rest.length;while(this.tailSize-this.tail[0].length>=this.keep)this.tailSize-=this.tail.shift().length;
 }
 text(max,mask){
  const read=parts=>mask(Buffer.concat(parts).toString('utf8')),complete=this.headSize+this.tailSize===this.total,half=Math.floor(max/2);
  let head,tail,hidden=0;
  if(complete){head=tail=read([...this.head,...this.tail]);if(head.length<=max)return{text:head,omitted:0};}
  else{head=read(this.head);tail=read(this.tail);hidden=SECRET;}
  const first=head.slice(0,Math.max(0,Math.min(half,head.length-hidden))),last=tail.slice(Math.max(hidden,tail.length-half));
  const omitted=Math.max(1,this.total-Buffer.byteLength(first)-Buffer.byteLength(last));
  return{text:`${first}\n[... ${omitted} bytes left out ...]\n${last}`,omitted};
 }
}
/** Both streams of a program in about `max` characters. The error output gets at least a quarter if it needs it. */
export function outputs(stdout,stderr,max,mask=text=>text){
 for(const room=Math.max(2000,max*1.15);;){
  const forErrors=Math.min(stderr.total,Math.max(Math.floor(max/4),max-stdout.total)),out=stdout.text(max-forErrors,mask),err=stderr.text(forErrors,mask);
  const size=JSON.stringify([out.text,err.text]).length;if(size<=room)return{stdout:out.text,stderr:err.text,omitted_bytes:out.omitted+err.omitted};
  max=Math.floor(max*room/size);
 }
}
