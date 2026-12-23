/**
 * Wildcard matching whose cost grows with pattern length times text length. The same patterns written as regular
 * expressions backtrack: one hostile name or .gitignore line like `*a*a*a*a*b` could stop the server for minutes.
 *
 * With paths: `*` and `?` stop at a slash, `**` crosses it, `**` before a slash also matches no folder at all.
 */
const LITERAL=0,ONE=1,CLASS=2,STAR=3,ANY=4,FOLDERS=5,IN_FOLDER=6;

function parseClass(chars,start){
 let i=start+1,negated=false;if(chars[i]==='!'||chars[i]==='^'){negated=true;i++;}
 const ranges=[],first=i,one=()=>{if(chars[i]==='\\'&&i+1<chars.length)i++;return chars[i++];};
 while(i<chars.length&&(chars[i]!==']'||i===first)){
  const from=one();
  if(chars[i]==='-'&&i+1<chars.length&&chars[i+1]!==']'){i++;ranges.push([from,one()]);}else ranges.push([from,from]);
 }
 return i<chars.length?{end:i,negated,ranges}:null;
}
function parse(pattern,{paths,classes}){
 const chars=[...pattern],tokens=[];
 for(let i=0;i<chars.length;i++){
  const c=chars[i];
  if(c==='*'){
   if(!paths){if(tokens.at(-1)?.type!==ANY)tokens.push({type:ANY});}
   else if(chars[i+1]!=='*')tokens.push({type:STAR});
   else{while(chars[i+1]==='*')i++;if(chars[i+1]==='/'){i++;tokens.push({type:FOLDERS},{type:IN_FOLDER});}else tokens.push({type:ANY});}
  }else if(c==='?')tokens.push({type:ONE});
  else if(c==='\\'&&classes&&i+1<chars.length)tokens.push({type:LITERAL,char:chars[++i]});
  else{const set=c==='['&&classes?parseClass(chars,i):null;if(set){tokens.push({type:CLASS,...set});i=set.end;}else tokens.push({type:LITERAL,char:c});}
 }
 return tokens;
}
/** Returns a test function. `classes` enables `[a-z]` and backslash escapes, as in .gitignore. */
export function compileGlob(pattern,{paths=true,classes=false,ignoreCase=false}={}){
 const fold=text=>ignoreCase?text.toLowerCase():text,tokens=parse(fold(pattern),{paths,classes}),end=tokens.length;
 // The fixed start and end reject nearly every candidate without the full comparison.
 const wild=tokens.findIndex(t=>t.type!==LITERAL),text=rows=>rows.map(t=>t.char).join('');
 if(wild<0){const whole=text(tokens);return value=>fold(String(value))===whole;}
 let last=end;while(tokens[last-1].type===LITERAL)last--;
 const head=text(tokens.slice(0,wild)),tail=text(tokens.slice(last));
 const accepts=(token,c)=>{
  if(token.type===LITERAL)return c===token.char;
  if(paths&&c==='/')return false;
  return token.type===ONE||token.type===CLASS&&token.ranges.some(([a,b])=>c>=a&&c<=b)!==token.negated;
 };
 return value=>{
  const subject=fold(String(value));if(!subject.startsWith(head)||!subject.endsWith(tail))return false;
  let mark=0,now=[],next=[];const seen=new Int32Array(end+1);
  const add=(list,state)=>{ // a state that may match nothing also starts the one after it
   for(;state<=end&&seen[state]!==mark;){seen[state]=mark;list.push(state);const type=tokens[state]?.type;if(type===STAR||type===ANY)state++;else if(type===FOLDERS)state+=2;else return;}
  };
  mark++;add(now,0);
  for(const c of subject){
   mark++;next.length=0;
   for(const state of now){
    if(state===end)continue;const token=tokens[state];
    if(token.type===ANY||token.type===STAR&&c!=='/')add(next,state);
    else if(token.type===FOLDERS||token.type===IN_FOLDER){const inside=token.type===FOLDERS?state+1:state;add(next,inside);if(c==='/')add(next,inside+1);}
    else if(token.type!==STAR&&accepts(token,c))add(next,state+1);
   }
   if(!next.length)return false;[now,next]=[next,now];
  }
  return now.includes(end);
 };
}
