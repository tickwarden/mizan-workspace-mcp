// AI-written (Claude): account administration from chat, ported from hardtools ht_operator.
// Only local accounts named in oauth.operators see the tool. Passwords never pass through chat.
export const isOperator=(policy,owner)=>Boolean(policy.oauth?.localAccounts)&&String(owner).startsWith('local:')&&(policy.oauth.operators??[]).includes(String(owner).slice(6));

export function operatorAction(accounts,self,{action,user,confirm,hours},baseUrl){
 const need=()=>{if(!user)throw new Error('user_required');return String(user).trim().toLowerCase();};
 const confirmed=target=>{if(confirm!==target)throw new Error('confirm_must_equal_username');if(target===self)throw new Error('cannot_target_own_account');return target;};
 if(action==='list')return{accounts:accounts.list()};
 if(action==='invite'){const code=accounts.invite(hours??24);return{invite_link:`${baseUrl??''}/invite/${code}`,valid_hours:hours??24,note:'Single use. Anyone holding this link can create one account.'};}
 if(action==='unlock'){accounts.unlock(need());return{unlocked:true};}
 if(action==='signout'){const target=confirmed(need());accounts.bumpVersion(target);return{signed_out:target};}
 if(action==='rotate_url'){const target=confirmed(need());accounts.rotateConnector(target);return{rotated:target,note:'The owner can read the new URL at /account.'};}
 if(action==='remove'){const target=confirmed(need());accounts.remove(target);return{removed:target};}
 throw new Error('unknown_action');
}
