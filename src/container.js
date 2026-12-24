// AI-written (Claude): run shell commands in a throwaway Docker container (hardtools workspace shell).
// No network, read-only image, no capabilities. Only the workspace root is mounted.
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const BRIDGE=fileURLToPath(new URL('./egress-bridge.cjs',import.meta.url));

const HOST_ENV=['PATH','HOME','DOCKER_HOST','DOCKER_CONTEXT','DOCKER_CONFIG','XDG_RUNTIME_DIR'];

export function containerCommand(policy,{argv,root,cwd,env,name,socketPath=null,interactive=false,uid=process.getuid?.(),gid=process.getgid?.()}){
 const c=policy.shell.container;
 if(/[,\n]/.test(root))throw new Error('workspace_path_not_mountable');
 const relative=path.relative(root,cwd).split(path.sep).join('/');
 const passed=Object.keys(env).filter(k=>k!=='PATH'&&k!=='HOME');
 // These would reconfigure the docker client itself, which receives the same environment.
 if(passed.some(k=>/^(?:DOCKER_|XDG_)/i.test(k)))throw new Error('variable_not_allowed_in_container_mode');
 const args=['run','--rm',...(interactive?['--interactive']:[]),'--pull','never','--name',name,'--network','none','--read-only','--tmpfs','/tmp',
  '--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit',String(c.pidsLimit),'--memory',`${c.memoryMb}m`,'--cpus',String(c.cpus),
  '--mount',`type=bind,src=${root},dst=/workspace${policy.fs.allowWrite?'':',readonly'}`,
  '--workdir',relative?`/workspace/${relative}`:'/workspace','--env','HOME=/tmp'];
 if(uid!==undefined&&gid!==undefined)args.push('--user',`${uid}:${gid}`);
 for(const key of passed)args.push('--env',key); // name only, so values stay out of the process list
 if(socketPath){
  if([BRIDGE,socketPath].some(x=>/[,\n]/.test(x)))throw new Error('egress_path_not_mountable');
  args.push('--mount',`type=bind,src=${BRIDGE},dst=/runtime/bridge.cjs,readonly`,'--mount',`type=bind,src=${socketPath},dst=/runtime/egress.sock`);
 }
 args.push(c.image,...(socketPath?['node','/runtime/bridge.cjs']:[]),...argv);
 const hostEnv={};for(const k of HOST_ENV)if(process.env[k]!==undefined)hostEnv[k]=process.env[k];
 for(const k of passed)hostEnv[k]=env[k];
 return{file:'docker',args,env:hostEnv};
}

export const killContainer=(name,signal='SIGKILL')=>{spawn('docker',['kill','--signal',signal,name],{stdio:'ignore'}).on('error',()=>{});};
