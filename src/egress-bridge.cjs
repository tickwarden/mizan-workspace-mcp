// AI-written (Claude): runs INSIDE the container. Exposes the mounted proxy socket on loopback,
// then runs the requested command with proxy variables set.
const net=require('node:net');
const {spawn}=require('node:child_process');
const [command,...args]=process.argv.slice(2);
const server=net.createServer(client=>{const upstream=net.connect('/runtime/egress.sock');client.on('error',()=>upstream.destroy());upstream.on('error',()=>client.destroy());client.pipe(upstream);upstream.pipe(client);});
server.listen(3128,'127.0.0.1',()=>{
 const proxy='http://127.0.0.1:3128';
 const child=spawn(command,args,{stdio:'inherit',env:{...process.env,HTTPS_PROXY:proxy,https_proxy:proxy,npm_config_https_proxy:proxy,NODE_USE_ENV_PROXY:'1'}});
 child.on('error',error=>{console.error(error.message);process.exit(127);});
 child.on('exit',(code,signal)=>process.exit(code??(signal?137:1)));
});
