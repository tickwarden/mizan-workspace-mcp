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
 /** What came after the first `from` bytes, as far as it was kept, and only whole lines unless `rest` is set. */
 since(from,mask,rest){
  const gap=this.total>this.headSize+this.tailSize,front=Buffer.concat(this.head).subarray(from,gap?Math.max(from,this.headSize-SECRET):undefined);
  const start=this.total-this.tailSize+(gap?SECRET:0),at=Math.max(from,start),back=this.tailSize?Buffer.concat(this.tail).subarray(at-(this.total-this.tailSize)):Buffer.alloc(0);
  const bytes=Buffer.concat([front,back]),end=rest?bytes.length:bytes.lastIndexOf(10)+1;
  return{text:mask(bytes.subarray(0,end).toString('utf8')),next:this.total-(bytes.length-end),missed:this.total-from-bytes.length};
 }
 text(max,mask,keep='both'){
  const read=parts=>mask(Buffer.concat(parts).toString('utf8')),complete=this.headSize+this.tailSize===this.total,front=keep==='start'?max:keep==='end'?0:Math.floor(max/2),back=keep==='start'?0:keep==='end'?max:front;
  let head,tail,hidden=0;
  if(complete){head=tail=read([...this.head,...this.tail]);if(head.length<=max)return{text:head,omitted:0};}
  else{head=read(this.head);tail=read(this.tail);hidden=SECRET;}
  const first=head.slice(0,Math.max(0,Math.min(front,head.length-hidden))),last=back?tail.slice(Math.max(hidden,tail.length-back)):'';
  const omitted=Math.max(1,this.total-Buffer.byteLength(first)-Buffer.byteLength(last));
  return{text:`${first&&`${first}\n`}[... ${omitted} bytes left out ...]${last&&`\n${last}`}`,omitted};
 }
}
/** Both streams of a program in about `max` characters. The error output gets at least a quarter if it needs it. */
export function outputs(stdout,stderr,max,mask=text=>text,keep='both'){
 for(const room=Math.max(2000,max*1.15);;){
  const forErrors=Math.min(stderr.total,Math.max(Math.floor(max/4),max-stdout.total)),out=stdout.text(max-forErrors,mask,keep),err=stderr.text(forErrors,mask,keep);
  const size=JSON.stringify([out.text,err.text]).length;if(size<=room)return{stdout:out.text,stderr:err.text,omitted_bytes:out.omitted+err.omitted};
  max=Math.floor(max*room/size);
 }
}
