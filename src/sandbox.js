import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {sha256,within} from './paths.js';

/**
 * Runs shell commands in bubblewrap when Linux allows it. Without this, a command runs as the server's own user and
 * can read the server's environment (admin password), its state directory and the files of every other account.
 * The rest of the file system stays as it was, so installed tools keep working.
 */
const BASE=['--unshare-user','--unshare-pid','--unshare-ipc','--die-with-parent','--new-session','--unshare-uts','--unshare-cgroup-try','--cap-drop','ALL','--ro-bind','/','/','--dev','/dev','--proc','/proc'];
// The full path: the command itself gets a shorter PATH, and Node would look for bwrap there.
let program=null;
export function sandboxAvailable(){
 if(program===null)program=process.platform==='linux'&&(process.env.PATH||'').split(path.delimiter).filter(dir=>path.isAbsolute(dir)).map(dir=>path.join(dir,'bwrap')).find(file=>fs.existsSync(file)&&spawnSync(file,[...BASE,'true'],{stdio:'ignore',timeout:10_000}).status===0)||false;
 return program!==false;
}
/** 'container', 'bubblewrap', 'unavailable' (required but missing: the shell must not run) or 'none'. */
export function isolationOf(policy){
 if(policy.shell.container.enabled)return'container';
 if(policy.shell.sandbox==='off')return'none';
 return sandboxAvailable()?'bubblewrap':policy.shell.sandbox==='require'?'unavailable':'none';
}
// AI-assisted change (Claude): only the workspace and a private /tmp (and home, per account) are writable.
const SECRET_DIRS=['.ssh','.aws','.gnupg','.kube','.docker','.config/gh'],SECRET_FILES=['.npmrc','.netrc','.git-credentials','.pypirc'];
/** Daemon sockets (Docker and others) live under /run; name resolution may need one file from there. */
function hideRun(){
 if(!fs.existsSync('/run'))return[];
 const args=['--tmpfs','/run'];let resolver=null;try{resolver=fs.realpathSync('/etc/resolv.conf');}catch{}
 if(resolver?.startsWith('/run/'))args.push('--ro-bind',resolver,resolver);
 return args;
}
const scratchOf=(state,privateHome)=>path.join(os.tmpdir(),`mizan-shell-${process.getuid()}`,sha256(Buffer.from(`${state}\0${privateHome}`)).slice(0,32));
/** AI-written (Claude): empties the private /tmp of an account. The /tmp of the machine is never touched. */
export function resetScratchTmp(stateDir,privateHome){
 if(privateHome===null||typeof process.getuid!=='function')return false;
 const tmp=path.join(scratchOf(path.resolve(stateDir),privateHome),'tmp'),st=fs.lstatSync(tmp,{throwIfNoEntry:false});
 if(!st?.isDirectory()||st.uid!==process.getuid())return false;
 // One entry that cannot be removed must not keep the others: the rest goes, and the answer is false.
 let emptied=true;
 try{for(const name of fs.readdirSync(tmp))try{fs.rmSync(path.join(tmp,name),{recursive:true,force:true});}catch{emptied=false;}}catch{return false;}
 return emptied;
}
/** `privateHome` names the account on a server where several accounts share one operating-system user. */
export function sandboxCommand(policy,{argv,cwd,env,stateDir,privateHome=null}){
 const args=[...BASE,...hideRun()],state=path.resolve(stateDir),home=os.homedir(),roots=policy.roots;
 if(!policy.shell.allowSchemes.length)args.push('--unshare-net');
 const passed={...env};
 if(privateHome!==null){
  const scratch=scratchOf(state,privateHome);
  const own=path.join(scratch,'home'),tmp=path.join(scratch,'tmp');
  for(const dir of [path.dirname(scratch),scratch,own,tmp]){fs.mkdirSync(dir,{recursive:true,mode:0o700});const st=fs.lstatSync(dir);if(!st.isDirectory()||st.uid!==process.getuid())throw new Error('sandbox_directory_unsafe');fs.chmodSync(dir,0o700);}
  if(path.dirname(home)!==home&&fs.existsSync(home)){
   args.push('--bind',own,home);passed.HOME=home;
   // Node itself may be installed below the home folder (nvm, volta).
   const runtime=path.dirname(path.dirname(process.execPath));if(within(home,runtime)&&runtime!==home)args.push('--ro-bind',runtime,runtime);
  }
  args.push('--tmpfs',path.dirname(scratch),'--bind',tmp,'/tmp');
 }else{
  args.push('--tmpfs','/tmp');
  for(const name of SECRET_DIRS){const dir=path.join(home,name);if(fs.statSync(dir,{throwIfNoEntry:false})?.isDirectory())args.push('--tmpfs',fs.realpathSync(dir));}
  for(const name of SECRET_FILES){const file=path.join(home,name);if(fs.statSync(file,{throwIfNoEntry:false})?.isFile())args.push('--ro-bind','/dev/null',fs.realpathSync(file));}
 }
 // Later mounts win: hide the state directory, then put the workspace (which may live inside it or under /tmp) back.
 const hidden=fs.existsSync(state)?fs.realpathSync(state):state,mount=real=>args.push(policy.fs.allowWrite?'--bind':'--ro-bind',real,real),real=roots.map(root=>fs.realpathSync(root));
 real.filter(root=>within(root,hidden)).forEach(mount);
 if(fs.existsSync(state))args.push('--tmpfs',hidden);
 real.filter(root=>!within(root,hidden)).forEach(mount);
 for(const source of policy.transfer.sources)args.push('--ro-bind',source,source);
 args.push('--chdir',fs.realpathSync(cwd),'--',...argv);
 return{file:program,args,env:passed,sandboxed:true};
}
