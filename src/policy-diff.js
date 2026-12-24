// AI-written (Claude): change preview and "does this loosen the policy?", ported from hardtools custom-profile.
const get=(o,path)=>path.split('.').reduce((x,k)=>x?.[k],o);
const show=v=>{const t=JSON.stringify(v)??'(unset)';return t.length>90?`${t.slice(0,87)}...`:t;};

export function diffPolicy(before,after,prefix=''){
 const rows=[];
 for(const key of new Set([...Object.keys(before??{}),...Object.keys(after??{})])){
  const a=before?.[key],b=after?.[key],path=prefix?`${prefix}.${key}`:key;
  if(JSON.stringify(a)===JSON.stringify(b))continue;
  if(a&&b&&typeof a==='object'&&typeof b==='object'&&!Array.isArray(a)&&!Array.isArray(b))rows.push(...diffPolicy(a,b,path));
  else rows.push(`${path}: ${show(a)} -> ${show(b)}`);
 }
 return rows;
}

const TURNS_ON=['fs.allowWrite','shell.enabled','network.enabled','oauth.localAccounts','oauth.connectorSignIn','shell.container.https'];
const TURNS_OFF=['audit.failClosed','session.isolateWorkspaces','admin.lockPolicy','oauth.requireVerifiedEmail','shell.container.enabled'];
const GROWS=['roots','shell.allowCommands','shell.envAllow','network.allowDomains','network.ports','oauth.allowedLogins','oauth.allowedEmails','oauth.redirectUris','oauth.githubScopes','transfer.sources'];
const SHRINKS=['fs.denyRead','fs.denyWrite','fs.sensitiveGlobs','shell.denyCommands','shell.denyArgs','network.denyDomains','tools.disabled'];
const LIMITS=['fs.maxReadBytes','fs.maxWriteBytes','fs.maxEntries','shell.timeoutMs','shell.backgroundTimeoutMs','shell.maxOutputBytes','shell.maxConcurrent','shell.container.memoryMb','shell.container.cpus','shell.container.pidsLimit','network.maxBytes','network.timeoutMs','session.ttlSeconds'];
const GUARD=['off','suspect','external'];
const SIGNUP=['off','invite','first','open'];
const LOCAL=['127.0.0.1','::1','localhost'];
const SANDBOX=['off','auto','require'];

/** Both arguments must be validated policies. Returns the reasons the new one is weaker. */
export function loosening(before,after){
 const out=[];
 for(const p of TURNS_ON)if(!get(before,p)&&get(after,p))out.push(`${p} is turned on`);
 for(const p of TURNS_OFF)if(get(before,p)&&!get(after,p))out.push(`${p} is turned off`);
 for(const p of GROWS){const added=(get(after,p)??[]).filter(x=>!(get(before,p)??[]).includes(x));if(added.length)out.push(`${p} adds ${show(added)}`);}
 for(const p of SHRINKS){const gone=(get(before,p)??[]).filter(x=>!(get(after,p)??[]).includes(x));if(gone.length)out.push(`${p} drops ${show(gone)}`);}
 for(const p of LIMITS)if(get(after,p)>get(before,p))out.push(`${p} rises from ${get(before,p)} to ${get(after,p)}`);
 for(const kind of ['limits','perMinute'])for(const[name,limit]of Object.entries(before.tools[kind])){const next=after.tools[kind][name];if(!(next<=limit))out.push(`tools.${kind}.${name} ${next===undefined?'is removed':`rises from ${limit} to ${next}`}`);}
 if(LOCAL.includes(before.admin.host)&&!LOCAL.includes(after.admin.host))out.push(`admin.host becomes ${after.admin.host}: other computers can connect`);
 if(SIGNUP.indexOf(after.oauth.signup)>SIGNUP.indexOf(before.oauth.signup))out.push(`oauth.signup becomes ${after.oauth.signup}`);
 if(before.shell.container.enabled&&after.shell.container.enabled&&before.shell.container.image!==after.shell.container.image)out.push('shell.container.image changes');
 if(SANDBOX.indexOf(after.shell.sandbox)<SANDBOX.indexOf(before.shell.sandbox))out.push(`shell.sandbox becomes ${after.shell.sandbox}`);
 if(GUARD.indexOf(after.guard.mode)<GUARD.indexOf(before.guard.mode))out.push(`guard.mode becomes ${after.guard.mode}`);
 return out;
}
