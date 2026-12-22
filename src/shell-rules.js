// AI-assisted (Claude): wildcard matching adapted from hardtools src/match.ts (MIT). No regex from policy.
const token=(pattern,value)=>new RegExp('^'+[...pattern].map(c=>c==='*'?'.*':c==='?'?'.':c.replace(/[|\\{}()[\]^$+?.]/g,'\\$&')).join('')+'$','s').test(value);
const prefix=(rule,argv)=>{const parts=rule.trim().split(/ +/);return parts.length<=argv.length&&parts.every((part,i)=>token(part,argv[i]));};
export function checkCommand(shell,argv){
  if(shell.denyCommands.some(rule=>prefix(rule,argv)))throw new Error('command_denied');
  if(argv.slice(1).some(arg=>shell.denyArgs.some(rule=>token(rule,arg))))throw new Error('argument_denied');
  if(!shell.allowCommands.some(rule=>prefix(rule,argv)))throw new Error('command_prefix_not_allowlisted');
}
