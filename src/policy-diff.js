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

const TURNS_ON=['fs.allowWrite','shell.enabled','network.enabled','oauth.localAccounts','shell.container.https','admin.tunnel'];
const TURNS_OFF=['audit.failClosed','session.isolateWorkspaces','admin.lockPolicy','oauth.requireVerifiedEmail','shell.container.enabled'];
const GROWS=['roots','shell.allowCommands','shell.envAllow','network.allowDomains','network.ports','oauth.allowedLogins','oauth.allowedEmails','oauth.redirectUris','oauth.githubScopes'];
const SHRINKS=['fs.denyRead','fs.denyWrite','fs.sensitiveGlobs','shell.denyCommands','shell.denyArgs','network.denyDomains','tools.disabled'];
const GUARD=['off','suspect','external'];
const SIGNUP=['off','invite','first','open'];
const SANDBOX=['off','auto','require'];

/** Both arguments must be validated policies. Returns the reasons the new one is weaker. */
export function loosening(before,after){
 const out=[];
 for(const p of TURNS_ON)if(!get(before,p)&&get(after,p))out.push(`${p} is turned on`);
 for(const p of TURNS_OFF)if(get(before,p)&&!get(after,p))out.push(`${p} is turned off`);
 for(const p of GROWS){const added=(get(after,p)??[]).filter(x=>!(get(before,p)??[]).includes(x));if(added.length)out.push(`${p} adds ${show(added)}`);}
 for(const p of SHRINKS){const gone=(get(before,p)??[]).filter(x=>!(get(after,p)??[]).includes(x));if(gone.length)out.push(`${p} drops ${show(gone)}`);}
 if(before.shell.allowCommands.length&&!after.shell.allowCommands.length)out.push('shell.allowCommands is emptied: every command is allowed');
 if(SIGNUP.indexOf(after.oauth.signup)>SIGNUP.indexOf(before.oauth.signup))out.push(`oauth.signup becomes ${after.oauth.signup}`);
 if(before.shell.container.enabled&&after.shell.container.enabled&&before.shell.container.image!==after.shell.container.image)out.push('shell.container.image changes');
 if(SANDBOX.indexOf(after.shell.sandbox)<SANDBOX.indexOf(before.shell.sandbox))out.push(`shell.sandbox becomes ${after.shell.sandbox}`);
 if(GUARD.indexOf(after.guard.mode)<GUARD.indexOf(before.guard.mode))out.push(`guard.mode becomes ${after.guard.mode}`);
 return out;
}
