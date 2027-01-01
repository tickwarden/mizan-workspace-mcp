import crypto from 'node:crypto';
import {compileGlob} from './glob.js';

// Per sign-in, so that one account cannot use up the forms of the others.
const MAX_REQUESTS=32,MAX_ALL=4096,MAX_FIELDS=8,MAX_CHOICES=12,MAX_TEXT=8192,MAX_TITLE=200,TTL_MS=15*60_000;
const kinds=new Set(['string','text','boolean','number','array','null']);
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const inputError=code=>{throw new Error(code);};
function parseValue(kind,raw){
 if(typeof raw!=='string'||raw.length>MAX_TEXT)inputError('invalid_input_value');
 switch(kind){
  case'string':case'text':return raw;
  case'boolean':if(raw==='true')return true;if(raw==='false')return false;inputError('boolean_expected');
  case'number':{if(!raw.trim()||!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim()))inputError('number_expected');const n=Number(raw);if(!Number.isFinite(n))inputError('number_expected');return n;}
  case'array':{let v;try{v=JSON.parse(raw);}catch{inputError('json_array_expected');}if(!Array.isArray(v)||v.length>100||v.some(x=>x!==null&&!['string','number','boolean'].includes(typeof x)))inputError('json_array_expected');return v;}
  case'null':if(!raw.trim()||raw.trim()==='null')return null;inputError('null_expected');
  default:inputError('invalid_input_kind');
 }
}
function normalizeChoices(input){if(input===undefined)return undefined;if(!Array.isArray(input)||input.length<2||input.length>MAX_CHOICES)inputError('choices_must_have_2_to_12_items');const seen=new Set();return input.map(x=>{const item=typeof x==='string'?{label:x,value:x}:x;if(!item||typeof item.label!=='string'||!item.label.trim())inputError('invalid_choice');const value=String(item.value??item.label);if(value.length>200||seen.has(value))inputError('invalid_choice');seen.add(value);return{value,label:item.label.slice(0,200),description:String(item.description??'').slice(0,400)};});}
/** One value to ask for. A form has several, everything else is a form with one. */
function normalizeField(f){
 const kind=String(f.kind??'string'),choices=normalizeChoices(f.choices);if(!kinds.has(kind))inputError('invalid_input_kind');
 if(choices&&kind!=='array'&&kind!=='string')inputError('choices_require_string_or_array');if(f.multiple&&(!choices||kind!=='array'))inputError('multiple_requires_array_choices');if(f.secret&&(kind!=='string'||choices))inputError('secret_field_must_be_unconstrained_string');
 if((f.min!==undefined||f.max!==undefined)&&!['string','text','number','array'].includes(kind))inputError('min_and_max_need_text_number_or_array');if(f.min>f.max)inputError('min_is_above_max');if(f.pattern!==undefined&&(!f.pattern||f.pattern.length>200||!['string','text'].includes(kind)))inputError('pattern_needs_text');
 return{kind,secret:Boolean(f.secret),required:f.required!==false,choices,multiple:Boolean(choices&&kind==='array'),min:f.min,max:f.max,pattern:f.pattern,default:f.default===undefined?undefined:String(f.default),placeholder:String(f.placeholder??'').slice(0,200),help:String(f.help??'').slice(0,400)};
}
function normalizeFields(input){if(!Array.isArray(input)||!input.length||input.length>MAX_FIELDS)inputError('fields_must_have_1_to_8_items');const seen=new Set();return input.map(f=>{if(!f||typeof f!=='object')inputError('invalid_field');const name=String(f.name??'').trim(),title=String(f.title??'').trim();if(!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name)||seen.has(name.toLowerCase())||!title||title.length>MAX_TITLE||!kinds.has(String(f.kind??'string')))inputError('invalid_field');seen.add(name.toLowerCase());return{name,title,...normalizeField(f)};});}
function valueForField(field,raw){
 if(raw===''&&field.default!==undefined)raw=field.default;if(raw===''&&!field.required)return null;if(field.required&&(raw===''||(field.multiple&&raw==='[]')))inputError('required_field_missing');const value=parseValue(field.kind,raw);
 if(field.choices){const values=field.multiple?value:[value];if(!Array.isArray(values)||values.some(v=>!field.choices.some(c=>c.value===String(v))))inputError('choice_not_allowed');}
 const size=typeof value==='number'?value:Array.isArray(value)?value.length:typeof value==='string'?[...value].length:null,what=typeof value==='number'?'number':Array.isArray(value)?'number_of_items':'length';
 if(size!==null&&field.min!==undefined&&size<field.min)inputError(`${what}_must_be_at_least_${field.min}`);if(size!==null&&field.max!==undefined&&size>field.max)inputError(`${what}_must_be_at_most_${field.max}`);
 if(field.pattern&&typeof value==='string'&&!compileGlob(field.pattern,{paths:false})(value))inputError(`must_look_like ${field.pattern}`);
 return value;
}
const titleOf=text=>{const title=String(text??'').trim();if(!title)inputError('title_required');if(title.length>MAX_TITLE)inputError(`title_too_long: at most ${MAX_TITLE} characters; details takes the rest`);return title;};
function page(title,body){return`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="same-origin"><title>${esc(title)} · Mizan</title><style>:root{color-scheme:light dark;--bg:#0a1220;--panel:#131f32;--fg:#e7edf7;--muted:#9aabc2;--line:#273851;--mint:#48d1a0;--err:#ff9b9b}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px system-ui,sans-serif}.wrap{max-width:680px;margin:7vh auto;padding:24px}.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:24px}h1{font-size:24px;margin-top:0}.muted{color:var(--muted);font-size:14px}.details{white-space:pre-wrap;overflow-wrap:anywhere}label{display:block;font-weight:650;margin:18px 0 7px}input,textarea,button{font:inherit}input[type=text],input[type=password],input[type=number],textarea{display:block;width:100%;padding:12px;border-radius:9px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}textarea{min-height:9em}.option{display:flex;gap:10px;align-items:flex-start;padding:10px;border:1px solid var(--line);border-radius:9px;margin:8px 0}.option input{margin-top:5px}.help{font-size:13px;color:var(--muted);margin:4px 0}.secret{color:#ffd080;font-size:13px}.actions{display:flex;gap:10px;margin-top:24px}button{border:0;border-radius:9px;padding:11px 16px;background:var(--mint);color:#041a14;font-weight:750;cursor:pointer}.cancel{background:#34445b;color:var(--fg)}.error{color:var(--err)}</style><main class="wrap"><section class="card">${body}</section></main></html>`;}
async function formBody(req){let size=0,parts=[];for await(const part of req.iterator({destroyOnReturn:false})){size+=part.length;if(size>65536)return null;parts.push(part);}return new URLSearchParams(Buffer.concat(parts).toString('utf8'));}
const asText=value=>typeof value==='string'?value:JSON.stringify(value);
const REDACTED_INPUT='[redacted:MIZAN_USER_INPUT]';

/** Memory-only, one-time browser input requests keyed to an MCP engine identity. */
export class InputStore{
 constructor(now=Date.now){this.now=now;this.items=new Map();this.active=new Map();this.waiters=new Map();this.secrets=new Map();}
 prune(){for(const[id,r]of this.items)if(r.expires<=this.now()){this.clear(r.owner,id);}}
 create(owner,baseUrl,args,{mode='input'}={}){
  this.prune();if(!baseUrl)throw new Error('interactive_input_requires_http');if(this.items.size>=MAX_ALL||[...this.items.values()].filter(r=>r.owner===owner).length>=MAX_REQUESTS)throw new Error('input_request_limit');
  const title=titleOf(args.title??args.question),id=crypto.randomBytes(24).toString('base64url');
  const item={id,owner,title,mode,details:String(args.details??'').slice(0,4000),created:this.now(),expires:this.now()+Math.min(TTL_MS,Math.max(60_000,(args.ttl_minutes??15)*60_000)),status:'pending'};
  if(mode==='ask'){
   if(args.yes_no&&args.options)throw new Error('choose_one_of: yes_no, options');
   item.options=args.yes_no?[{value:'yes',label:'Yes',description:''},{value:'no',label:'No',description:''}]:normalizeChoices(args.options)??[];
   item.min=args.min_choices;item.max=args.max_choices;item.multi=Boolean(args.multi||item.min>1||item.max>1);if((item.min??0)>(item.max??item.options.length)||item.max!==undefined&&!item.options.length||(item.min??0)>item.options.length)throw new Error('min_choices_does_not_fit');
   item.allowCustom=args.allow_custom??!args.yes_no;if(!item.options.length&&!item.allowCustom)throw new Error('options_required_without_custom_answer');item.skippable=Boolean(args.skippable);
   if(args.default!==undefined){item.default=String(args.default).slice(0,MAX_TEXT);if(item.options.length&&!item.options.some(o=>o.value===item.default))throw new Error('default_is_not_an_option');}
  }else{item.submitLabel=String(args.submit_label??'').trim().slice(0,40);if(args.fields?.length)item.fields=normalizeFields(args.fields);else Object.assign(item,normalizeField(args),{required:false});}
  this.items.set(id,item);this.active.set(owner,id);return{request_id:id,status:item.status,title:item.title,expires_in_s:Math.ceil((item.expires-this.now())/1000),url:`${baseUrl}/ui/input/${id}`};
 }
 get(owner,id){this.prune();const key=id||this.active.get(owner),r=key&&this.items.get(key);if(!r||r.owner!==owner)throw new Error('input_request_not_found');return r;}
 list(owner){this.prune();return[...this.items.values()].filter(r=>r.owner===owner).map(r=>({request_id:r.id,title:r.title,status:r.status,expires_in_s:Math.max(0,Math.ceil((r.expires-this.now())/1000)),secret:r.secret||r.fields?.some(f=>f.secret)||false}));}
 view(r){const base={request_id:r.id,status:r.status,title:r.title,expires_in_s:Math.max(0,Math.ceil((r.expires-this.now())/1000))};if(r.mode==='ask')return{...base,mode:'ask',selected:r.answer?.selected||[],custom:r.answer?.custom||''};if(r.fields){const values={},filled={};for(const f of r.fields){const v=r.values?.[f.name];values[f.name]=f.secret?null:(v??null);filled[f.name]=v!==undefined&&v!==null;}return{...base,mode:'form',fields:r.fields.map(({name,title,kind,secret,required})=>({name,title,kind,secret,required})),values,filled};}return{...base,kind:r.kind,secret:r.secret,value:r.secret?null:(r.value??null),...(r.secret?{filled:r.status==='ready'}:{})};}
 /** The answers of a form that are not secret, by field name. A single value is called USER_INPUT. */
 open(r){if(r.status!=='ready'||r.mode==='ask')return{};const rows=r.fields?r.fields.filter(f=>!f.secret).map(f=>[f.name,r.values[f.name]]):r.secret?[]:[['USER_INPUT',r.value]];return Object.fromEntries(rows.filter(([,value])=>value!==null&&value!==undefined).map(([name,value])=>[name,asText(value)]));}
 submit(id,data){
  const r=this.items.get(id);if(!r||r.expires<=this.now()||r.status!=='pending')throw new Error('input_request_closed');
  if(r.mode==='ask'){
   const selected=data.getAll('selected');if(selected.some(x=>!r.options.some(o=>o.value===x))||(!r.multi&&selected.length>1))throw new Error('invalid_selection');const custom=(data.get('custom')||'').slice(0,MAX_TEXT);if(!r.allowCustom&&custom)throw new Error('custom_answer_disabled');if(!selected.length&&!custom)throw new Error('answer_required');
   if(r.min&&selected.length<r.min&&!custom)throw new Error(`choose_at_least_${r.min}`);if(r.max&&selected.length>r.max)throw new Error(`choose_at_most_${r.max}`);r.answer={selected,custom};
  }else{
   const values={},read=(f,name)=>{const raw=f.multiple?JSON.stringify(data.getAll(name)):data.get(name)??'',value=f.required?valueForField(f,raw):f.kind==='null'&&!raw.trim()?null:f===r&&!f.choices&&raw===''?parseValue(f.kind,raw):valueForField(f===r?{...f,required:Boolean(f.choices),default:undefined}:f,raw);if(f.secret&&value!==null){if(String(value).length<4)inputError('secret_value_must_be_at_least_4_characters');this.rememberSecret(r.owner,String(value));}return value;};
   if(r.fields){for(const f of r.fields)values[f.name]=read(f,`field_${f.name}`);r.values=values;}else r.value=read(r,'field_value');
  }
  r.status='ready';r.submitted=this.now();this.notify(id);return r;
 }
 cancel(owner,id){const r=this.get(owner,id);if(r.status!=='pending')throw new Error('input_request_closed');r.status='cancelled';this.notify(r.id);return{cancelled:true,request_id:r.id};}
 clear(owner,id){const r=this.items.get(id||this.active.get(owner));if(!r||r.owner!==owner)return false;const values=[];if(r.secret&&r.value!=null)values.push(asText(r.value));for(const f of r.fields||[])if(f.secret&&r.values?.[f.name]!=null)values.push(asText(r.values[f.name]));const list=this.secrets.get(owner)||[];this.secrets.set(owner,list.filter(x=>!values.includes(x)));this.items.delete(r.id);if(this.active.get(owner)===r.id)this.active.delete(owner);this.notify(r.id);return true;}
 // AI-assisted fix (Claude): a shell call with inherit_user_input gets the real answers, secrets included.
 // The placeholder broke every command that needs a token. Output is still masked by mask().
 envFor(owner){const r=this.items.get(this.active.get(owner));if(!r||r.status!=='ready'||r.expires<=this.now())return{};const out={};if(r.mode==='ask')return out;if(r.fields){out.MIZAN_USER_INPUT=JSON.stringify(r.values);for(const f of r.fields){const value=r.values[f.name];if(value!==null&&value!==undefined)out[`MIZAN_USER_INPUT_${f.name.toUpperCase()}`]=asText(value);}}else out.MIZAN_USER_INPUT=asText(r.value);return out;}
 mask(owner,text){let out=String(text);for(const secret of this.secrets.get(owner)||[])if(secret.length>=4)out=out.split(secret).join(REDACTED_INPUT);return out;}
 rememberSecret(owner,value){if(value.length<4)return;const list=this.secrets.get(owner)||[];this.secrets.set(owner,[value,...list.filter(x=>x!==value)].slice(0,16));}
 revokeOwner(owner){for(const[id,r]of this.items)if(r.owner===owner)this.clear(owner,id);this.secrets.delete(owner);}
 wait(owner,id,ms,signal){const deadline=this.now()+Math.min(120_000,Math.max(0,ms));return new Promise(resolve=>{const check=()=>{clearTimeout(timer);const r=this.items.get(id);if(!r||r.owner!==owner||r.status!=='pending'||this.now()>=deadline||signal?.aborted){cleanup();resolve(r??{id,mode:'input',status:'expired',title:'',expires:this.now()});return;}timer=setTimeout(check,Math.min(250,deadline-this.now()));};const cleanup=()=>{clearTimeout(timer);const set=this.waiters.get(id);set?.delete(check);if(set&&!set.size)this.waiters.delete(id);};let timer;const set=this.waiters.get(id)||new Set();set.add(check);this.waiters.set(id,set);check();});}
 notify(id){const set=this.waiters.get(id);if(!set)return;this.waiters.delete(id);for(const fn of set)fn();}
 /** What the in-chat view needs to draw a request. Field names are the ones submit() reads. */
 form(r,baseUrl){
  const base={title:r.title,details:r.details,submitUrl:`${baseUrl}/ui/app/${r.id}`};
  if(r.mode==='ask'){
   const fields=[],hint=r.min&&r.max?`Choose ${r.min} to ${r.max}.`:r.min?`Choose at least ${r.min}.`:r.max?`Choose at most ${r.max}.`:'';
   if(r.options.length)fields.push({name:'selected',title:'Options',choices:r.options,multiple:r.multi,default:r.default});
   if(r.allowCustom)fields.push({name:'custom',title:r.options.length?'Other answer':'Your answer',kind:'string',default:r.options.length?undefined:r.default});
   return{...base,hint,skippable:r.skippable,fields};
  }
  const boolean=[{value:'true',label:'true'},{value:'false',label:'false'}];
  const fields=(r.fields||[{...r,name:'value',title:r.title,required:Boolean(r.choices)}]).map(({name,title,kind,secret,required,choices,multiple,default:preset,placeholder,help,min,max,pattern})=>({name:`field_${name}`,title,kind,secret,required,choices:choices||(kind==='boolean'?boolean:undefined),multiple,default:preset,placeholder,help,min,max,pattern}));
  return{...base,submitLabel:r.submitLabel,fields};
 }
 /** Submissions of the in-chat view. It runs on the client's own origin, so CORS is open here: the random
  * request id is what authorizes, no cookie is read, and only the status of the request is answered. */
 async handleApp(req,res,id){
  const send=(status,body)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','access-control-allow-origin':'*'});res.end(JSON.stringify(body));return true;};
  if(req.method!=='POST')return send(405,{error:'method_not_allowed'});
  const r=this.items.get(id);if(!r||r.expires<=this.now())return send(410,{error:'request_expired'});if(r.status!=='pending')return send(409,{error:'input_request_closed'});
  try{
   if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']||''))return send(415,{error:'unsupported_form_encoding'});
   const data=await formBody(req);if(!data){res.setHeader('connection','close');return send(413,{error:'answer_too_long'});}
   // The body took time to arrive: another submission may have closed the request meanwhile.
   if(r.status!=='pending')return send(409,{error:'input_request_closed'});
   if(!this.finish(r,data.get('_action')))this.submit(id,data);
   return send(200,{status:r.status});
  }catch(e){return send(400,{error:String(e.message)});}
 }
 /** Skip and cancel, for both kinds of page. */
 finish(r,action){if(action!=='cancel'&&!(action==='skip'&&r.skippable))return false;r.status=action==='skip'?'skipped':'cancelled';this.notify(r.id);return true;}
 async handle(req,res,pathname,expectedOrigin){
  const m=/^\/ui\/(input|app)\/([A-Za-z0-9_-]{32})$/.exec(pathname);if(!m)return false;if(m[1]==='app')return this.handleApp(req,res,m[2]);const id=m[2],r=this.items.get(id);const headers={'cache-control':'no-store','referrer-policy':'same-origin','x-content-type-options':'nosniff','x-frame-options':'DENY','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};const send=(status,body)=>{res.writeHead(status,{'content-type':'text/html; charset=utf-8',...headers});res.end(body);return true;};
  if(!r||r.expires<=this.now())return send(410,page('Request expired','<h1>Request expired</h1><p class="muted">Return to the MCP conversation and ask again.</p>'));if(r.status!=='pending')return send(409,page('Already answered','<h1>This request is already closed.</h1>'));if(req.method==='GET')return send(200,this.render(r));if(req.method!=='POST'){res.writeHead(405,{...headers,allow:'GET, POST'});res.end();return true;}
  const origin=req.headers.origin;if(origin){const current=expectedOrigin||`${req.socket.encrypted?'https':'http'}://${req.headers.host}`;if(!URL.canParse(origin)||new URL(origin).origin!==current)return send(403,page('Request refused','<h1>Origin check failed</h1>'));}
  try{
   if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(req.headers['content-type']||''))return send(415,page('Unsupported form','<h1>Unsupported form encoding</h1>'));const data=await formBody(req);if(!data){res.setHeader('connection','close');return send(413,page('Answer too long','<h1>The answer is too long</h1><p><a href="">Back to the form</a></p>'));}
   const action=data.get('_action');if(r.status==='pending'&&this.finish(r,action)){return send(200,action==='skip'?page('Skipped','<h1>Question skipped</h1><p class="muted">Return to the MCP conversation.</p>'):page('Cancelled','<h1>Response cancelled</h1><p class="muted">Return to the MCP conversation.</p>'));}
   this.submit(id,data);return send(200,page('Submitted','<h1>Response submitted</h1><p class="muted">Return to the MCP conversation. The answer is single-use and will not be shown on this page again.</p>'));
  }catch(e){return send(400,this.render(r,String(e.message)));}
 }
 render(r,error=''){
  let body=`<h1>${esc(r.title)}</h1>${r.details?`<p class="details">${esc(r.details)}</p>`:''}<p class="muted">This one-time form expires in about ${Math.ceil((r.expires-this.now())/60_000)} minute(s). Never enter credentials unless you trust the MCP operator.</p>${error?`<p class="error">${esc(error)}</p>`:''}<form method="post" autocomplete="off">`;
  if(r.mode==='ask'){
   if(r.min||r.max)body+=`<p class="help">Choose ${r.min&&r.max?`${r.min} to ${r.max}`:r.min?`at least ${r.min}`:`at most ${r.max}`}.</p>`;
   body+=r.options.map(o=>`<label class="option"><input type="${r.multi?'checkbox':'radio'}" name="selected" value="${esc(o.value)}"${r.default===o.value?' checked':''}><span><b>${esc(o.label)}</b>${o.description?`<span class="help">${esc(o.description)}</span>`:''}</span></label>`).join('');
   if(r.allowCustom)body+=`<label for="custom">${r.options.length?'Other answer':'Your answer'}</label><input id="custom" name="custom" type="text" maxlength="8192"${!r.options.length&&r.default!==undefined?` value="${esc(r.default)}"`:''}>`;
  }else for(const f of r.fields||[{...r,name:'value',required:true}]){
   const name=`field_${esc(f.name)}`,limits=f.kind==='number'?[['min',f.min],['max',f.max]]:['string','text'].includes(f.kind)?[['minlength',f.min],['maxlength',Math.min(f.max??MAX_TEXT,MAX_TEXT)]]:[['maxlength',MAX_TEXT]],rules=`${f.required?'required ':''}${f.placeholder?`placeholder="${esc(f.placeholder)}" `:''}${limits.filter(x=>x[1]!==undefined).map(([key,value])=>`${key}="${esc(value)}"`).join(' ')}`;
   body+=`<label for="${name}">${esc(f.title)}${f.secret?' <span class="secret">(secret; hidden from the model)</span>':''}</label>`;const choices=f.choices||(f.kind==='boolean'?[{value:'true',label:'true'},{value:'false',label:'false'}]:null);
   if(choices)body+=choices.map(o=>`<label class="option"><input type="${f.multiple?'checkbox':'radio'}" name="${name}" value="${esc(o.value)}"${f.default===o.value?' checked':''}><span><b>${esc(o.label)}</b>${o.description?`<span class="help">${esc(o.description)}</span>`:''}</span></label>`).join('');
   else if(f.kind==='text')body+=`<textarea id="${name}" name="${name}" ${rules}>${esc(f.default)}</textarea>`;
   else body+=`<input id="${name}" name="${name}" type="${f.kind==='number'?'number':f.secret?'password':'text'}" ${f.kind==='number'?'step="any" ':''}${rules}${f.default!==undefined?` value="${esc(f.default)}"`:''}>`;
   if(f.pattern)body+=`<p class="help">Looks like ${esc(f.pattern)}</p>`;if(f.help)body+=`<p class="help">${esc(f.help)}</p>`;
  }
  return page('Mizan input',`${body}<div class="actions"><button type="submit">${esc(r.submitLabel||'Submit once')}</button>${r.skippable?'<button class="cancel" type="submit" name="_action" value="skip" formnovalidate>Skip</button>':''}<button class="cancel" type="submit" name="_action" value="cancel" formnovalidate>Cancel</button></div></form>`);
 }
}
