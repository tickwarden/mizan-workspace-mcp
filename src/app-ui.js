// AI-written (Claude): The form of mizan_ask and mizan_user_input as an MCP App (SEP-1865, 2026-01-26), shown inside the chat.
// Answers go from the view straight to this server. They never pass through a tool call, so the model and
// the conversation do not receive secret values.
export const FORM_URI='ui://mizan/form';
export const FORM_MIME='text/html;profile=mcp-app';
export const FORM_META='mizan/form';

const STYLE=`
:root{color-scheme:light dark;--ink:var(--color-text-primary,light-dark(#14213a,#e7edf7));--soft:var(--color-text-secondary,light-dark(#56657c,#9aabc2));--line:var(--color-border-primary,light-dark(#cbd5e3,#33476a));--field:var(--color-background-primary,light-dark(#fff,#0a1220));--mint:#48d1a0;--err:var(--color-text-danger,light-dark(#b3261e,#ff9b9b))}
*{box-sizing:border-box}body{margin:0;padding:16px;background:transparent;color:var(--ink);font:15px/1.5 var(--font-sans,system-ui,sans-serif)}
h1{font-size:17px;margin:0 0 4px}p{margin:4px 0;overflow-wrap:anywhere}.soft{color:var(--soft);font-size:13px}.details{white-space:pre-wrap}.error{color:var(--err)}
fieldset{border:0;padding:0;margin:14px 0 0;min-width:0}legend{font-weight:600;padding:0;margin-bottom:6px}
input[type=text],input[type=password],input[type=number],textarea{width:100%;font:inherit;color:inherit;background:var(--field);border:1px solid var(--line);border-radius:8px;padding:9px 11px}textarea{min-height:7em}
.option{display:flex;gap:9px;align-items:baseline;padding:8px 0;border-top:1px solid var(--line)}.option:last-of-type{border-bottom:1px solid var(--line)}.option small{display:block;color:var(--soft)}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}button{font:inherit;font-weight:600;border:1px solid var(--line);border-radius:8px;padding:8px 14px;background:transparent;color:inherit;cursor:pointer}button.main{background:var(--mint);border-color:var(--mint);color:#041a14}button:disabled{opacity:.5;cursor:default}
:focus-visible{outline:2px solid var(--mint);outline-offset:2px}
`;

// Runs in the view. Every text that comes from a tool call is set with textContent, never as markup.
const SCRIPT=`
const root=document.getElementById('root'),pending=new Map();let serial=0;
const post=message=>window.parent.postMessage({jsonrpc:'2.0',...message},'*');
const request=(method,params)=>new Promise((resolve,reject)=>{const id=++serial;pending.set(id,{resolve,reject});post({id,method,params});});
const el=(tag,props={},...children)=>{const node=Object.assign(document.createElement(tag),props);node.append(...children);return node;};
const show=(...nodes)=>root.replaceChildren(...nodes);
const note=(text,kind='soft')=>el('p',{className:kind,textContent:text});
const theme=context=>{if(context?.theme)document.documentElement.style.colorScheme=context.theme;for(const[key,value]of Object.entries(context?.styles?.variables??{}))if(value)document.documentElement.style.setProperty(key,value);};

function option(field,choice){
 const input=el('input',{type:field.multiple?'checkbox':'radio',name:field.name,value:choice.value,checked:field.default===choice.value,required:Boolean(field.required&&!field.multiple)});
 const text=el('span',{},choice.label);if(choice.description)text.append(el('small',{textContent:choice.description}));
 return el('label',{className:'option'},input,text);
}
function control(field){
 const set=el('fieldset',{},el('legend',{textContent:field.title+(field.secret?' (secret, hidden from the model)':'')}));
 if(field.choices)set.append(...field.choices.map(choice=>option(field,choice)));
 else{
  const input=el(field.kind==='text'?'textarea':'input',{name:field.name,required:Boolean(field.required),placeholder:field.placeholder??'',ariaLabel:field.title});
  if(field.kind!=='text')input.type=field.kind==='number'?'number':field.secret?'password':'text';
  if(field.kind==='number'){input.step='any';if(field.min!==undefined)input.min=field.min;if(field.max!==undefined)input.max=field.max;}
  if(field.default!==undefined)input.value=field.default;
  input.autocomplete='off';set.append(input);
 }
 if(field.pattern)set.append(note('Looks like '+field.pattern));
 if(field.help)set.append(note(field.help));
 return set;
}

function draw(form,url){
 const error=el('p',{className:'error',role:'alert'}),actions=el('div',{className:'actions'});
 // A sandboxed frame without allow-forms never fires "submit", so the buttons act on click.
 const node=el('form');
 node.append(el('h1',{textContent:form.title}));
 if(form.details)node.append(note(form.details,'details'));
 if(form.hint)node.append(note(form.hint));
 node.append(...form.fields.map(control),error,actions);
 const send=async action=>{
  const body=new URLSearchParams(action?{_action:action}:new FormData(node));
  const buttons=[...actions.children];buttons.forEach(b=>b.disabled=true);error.textContent='';
  try{
   const response=await fetch(form.submitUrl,{method:'POST',body,credentials:'omit',referrerPolicy:'no-referrer'});
   const result=await response.json();
   if(response.ok){show(el('h1',{textContent:form.title}),note({ready:'Answer sent. Return to the conversation.',skipped:'Question skipped.',cancelled:'Cancelled.'}[result.status]??'Done.'));return;}
   if(response.status===409||response.status===410){show(el('h1',{textContent:form.title}),note('This form is closed or has expired. Ask for a new one.'));return;}
   error.textContent=result.error??'The answer was refused.';
  }catch{
   error.textContent='The form could not reach the server from here. Open it in the browser instead.';
   if(url&&!actions.querySelector('.open'))actions.append(el('button',{type:'button',className:'open',textContent:'Open in browser',onclick:()=>request('ui/open-link',{url})}));
  }
  [...actions.children].forEach(b=>b.disabled=false);
 };
 actions.append(el('button',{type:'button',className:'main',textContent:form.submitLabel||'Send answer',onclick:()=>{if(node.reportValidity())send();}}));
 if(form.skippable)actions.append(el('button',{type:'button',textContent:'Skip',onclick:()=>send('skip')}));
 actions.append(el('button',{type:'button',textContent:'Cancel',onclick:()=>send('cancel')}));
 node.addEventListener('submit',event=>event.preventDefault());
 show(node);
}

function result(params){
 let data={};try{data=JSON.parse(params?.content?.find(item=>item.type==='text')?.text??'{}');}catch{}
 const form=params?._meta?.['mizan/form'];
 if(form)return draw(form,data.url);
 if(params?.isError)return show(note('The form could not be created.','error'));
 if(data.url&&data.status==='pending'&&data.message){
  return show(note('This client did not pass the form on. Open it in the browser.'),el('div',{className:'actions'},el('button',{type:'button',textContent:'Open form',onclick:()=>request('ui/open-link',{url:data.url})})));
 }
 show(note(data.status?'Form status: '+data.status:'Done.'));
}

window.addEventListener('message',event=>{
 if(event.source!==window.parent)return;const message=event.data;if(message?.jsonrpc!=='2.0')return;
 if(message.method===undefined){const waiting=pending.get(message.id);if(!waiting)return;pending.delete(message.id);message.error?waiting.reject(message.error):waiting.resolve(message.result);return;}
 if(message.method==='ui/notifications/tool-result')result(message.params);
 else if(message.method==='ui/notifications/host-context-changed')theme(message.params);
 else if(message.method==='ui/notifications/tool-cancelled')show(note('Cancelled.'));
 else if(message.id!==undefined)post({id:message.id,result:{}});
});
request('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'mizan-form',version:'1.0.0'},appCapabilities:{}}).then(answer=>{
 theme(answer?.hostContext);post({method:'ui/notifications/initialized',params:{}});
 new ResizeObserver(()=>post({method:'ui/notifications/size-changed',params:{width:Math.ceil(document.documentElement.scrollWidth),height:Math.ceil(document.body.getBoundingClientRect().height)}})).observe(document.body);
});
`;

const HTML=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mizan form</title><style>${STYLE}</style></head><body><main id="root" aria-live="polite"><p class="soft">Loading the form…</p></main><script>${SCRIPT}</script></body></html>`;

/** The resource a client reads before it shows a form. The view may only talk to this server. */
export function formResource(baseUrl){
 return{uri:FORM_URI,mimeType:FORM_MIME,text:HTML,_meta:{ui:{csp:{connectDomains:[new URL(baseUrl).origin]},prefersBorder:true}}};
}
