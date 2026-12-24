// AI-written (Claude): Splits one command text into argv. No shell runs it, so shell syntax is refused instead of being passed on
// as ordinary text: the command rules then see exactly the program and arguments that will run.
const OPERATORS=new Set(['|','&',';','<','>','(',')','`','\n','\r']);
const EXPANDS=/^\$[A-Za-z0-9_{(?@*#!$-]/;
const refuse=what=>{throw new Error(`shell_syntax_not_supported: ${what}. Quote it to pass it as text, give several commands as an array, or run ["sh","-c","..."] through argv if sh is allowed.`);};

export function splitCommand(line){
 const text=line.trim(),words=[];let word='',open=false,quote='';
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(quote==="'"){if(c==="'")quote='';else word+=c;continue;}
  if(quote==='"'){
   if(c==='"')quote='';
   else if(c==='\\'&&'"\\$`\n'.includes(text[i+1]??'\0')){const next=text[++i];if(next!=='\n')word+=next;}
   else if(c==='`'||EXPANDS.test(text.slice(i,i+2)))refuse(`expansion with ${c}`);
   else word+=c;
   continue;
  }
  if(c==='"'||c==="'"){quote=c;open=true;}
  else if(c==='\\'){const next=text[++i];if(next===undefined)throw new Error('command_ends_with_backslash');if(next!=='\n'){word+=next;open=true;}}
  else if(c===' '||c==='\t'){if(open)words.push(word);word='';open=false;}
  else if(OPERATORS.has(c))refuse(c==='\n'||c==='\r'?'a new line':`the operator ${c}`);
  else if(EXPANDS.test(text.slice(i,i+2)))refuse('variable expansion with $');
  else{word+=c;open=true;}
 }
 if(quote)throw new Error('unterminated_quote');
 if(open)words.push(word);
 if(!words.length)throw new Error('command_is_empty');
 return words;
}
