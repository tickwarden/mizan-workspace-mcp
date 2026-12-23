// Command prefix rules, after hardtools src/match.ts (MIT). See CREDITS.md.
import {compileGlob} from './glob.js';

const token=(pattern,value)=>compileGlob(pattern,{paths:false})(value);
const prefix=(rule,argv)=>{const parts=rule.trim().split(/ +/);return parts.length<=argv.length&&parts.every((part,i)=>token(part,argv[i]));};
export function checkCommand(shell,argv){
  if(shell.denyCommands.some(rule=>prefix(rule,argv)))throw new Error('command_denied');
  if(argv.slice(1).some(arg=>shell.denyArgs.some(rule=>token(rule,arg))))throw new Error('argument_denied');
  if(!shell.allowCommands.some(rule=>prefix(rule,argv)))throw new Error('command_prefix_not_allowlisted');
}
// These make an allowed program start another one or load other code: `git diff` runs $GIT_EXTERNAL_DIFF.
const LOADS_CODE=/^(?:(?:GIT|NPM_CONFIG|BASH|CARGO|PHP|SSH|DOCKER|XDG)_.*|(?:PYTHON|PERL|RUBY|LESS|MAKE).*|NODE_(?!ENV$).*|CC|CXX|ZDOTDIR|SHELL|VISUAL|CLASSPATH|.*(?:PAGER|EDITOR|BROWSER|ASKPASS|COMMAND|OPTIONS|OPTS?|FLAGS|WRAPPER))$/;
const NEVER=/^(?:PATH|HOME|NODE_OPTIONS|IFS|ENV|BASH_ENV|(?:LD|DYLD)_.*)$/;
/** A narrow command list means little if a variable can choose the program. With `*` every command is allowed anyway. */
export function checkVariable(shell,name){
  if(!/^[A-Z_][A-Z0-9_]{0,63}$/.test(name)||NEVER.test(name))throw new Error('invalid_variable_name');
  if(!shell.allowCommands.includes('*')&&LOADS_CODE.test(name))throw new Error('variable_can_start_other_programs');
}
