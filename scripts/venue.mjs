// Optional, standalone event server. Runs only when manually started on a trusted LAN.
import {networkInterfaces} from 'node:os';
import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import {binding,migrate} from '../server/local-sqlite.mjs';
import worker from '../dist/server/index.js';

const hosts=Object.entries(networkInterfaces()).flatMap(([name,items])=>items
  .filter(x=>x.family==='IPv4'&&!x.internal&&/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(x.address))
  .map(x=>({name,ip:x.address})));
if(!hosts.length)throw Error('Connect this laptop to a private Wi-Fi or wired network first.');
console.log('Studio Rush | Trusted LAN only. Phones must be able to reach this laptop. HTTP is unencrypted.');
hosts.forEach((h,i)=>console.log((i+1)+'. '+h.name+'  '+h.ip));
const rl=createInterface({input:process.stdin,output:process.stdout});
const selected=Number(await rl.question('Choose your venue network [1] ')||1);
rl.close();
const host=hosts[selected-1]?.ip;
if(!host)throw Error('Invalid network.');
const port=8787,origin='http://'+host+':'+port;
const database=new DatabaseSync(fileURLToPath(new URL('../venue.sqlite',import.meta.url)));
await migrate(database);
const env={DB:binding(database),localJoinOrigin:origin};
const remoteAllowed=new Set(['/api/join','/api/avatar','/api/submit','/api/state','/api/events']);
const server=createServer(async(incoming,outgoing)=>{
  try{
    const local=incoming.socket.remoteAddress===host;
    const url=new URL(incoming.url,origin);
    if(incoming.headers.host!==new URL(origin).host||url.origin!==origin||
       (incoming.headers.origin&&incoming.headers.origin!==origin)){
      outgoing.writeHead(403).end();return;
    }
    if(!local&&((url.pathname.startsWith('/api/')&&!remoteAllowed.has(url.pathname))||
       url.pathname==='/presenter'||url.pathname==='/projector'||url.searchParams.has('projector'))){
      outgoing.writeHead(403).end('Presenter controls are on the host laptop.');return;
    }
    const headers=new Headers(incoming.headers);
    if(!local&&url.pathname.startsWith('/api/')&&incoming.method!=='GET'&&headers.get('origin')!==origin){
      outgoing.writeHead(403).end();return;
    }
    if(!local)headers.set('cookie',(headers.get('cookie')||'').split(';').filter(k=>k.trim().startsWith('sr_p_')).join(';'));
    const controller=new AbortController();
    outgoing.once('close',()=>controller.abort());
    const init={method:incoming.method,headers,signal:controller.signal};
    if(!['GET','HEAD'].includes(init.method)){init.body=Readable.toWeb(incoming);init.duplex='half';}
    const res=await worker.fetch(new Request(url,init),env,{waitUntil:p=>p.catch(console.error)});
    outgoing.statusCode=res.status;
    for(const [name,value] of res.headers)if(name!=='set-cookie'&&name!=='strict-transport-security')outgoing.setHeader(name,value);
    if(res.headers.has('set-cookie'))outgoing.setHeader('set-cookie',res.headers.getSetCookie().map(x=>x.replace('; Secure;',';')));
    if(!res.body)return outgoing.end();
    outgoing.flushHeaders();
    const body=Readable.fromWeb(res.body);
    outgoing.once('close',()=>body.destroy());
    body.on('error',()=>outgoing.destroy()).pipe(outgoing);
  }catch(e){console.error(e.message);if(!outgoing.headersSent)outgoing.writeHead(500);outgoing.end();}
});
server.listen(port,host,()=>{
  console.log('Presenter on this laptop: '+origin+'/presenter');
  console.log('Phones: '+origin+'/join  |  Use the QR on the projector. Keep this window open. Ctrl+C stops the game server.');
  if(process.platform==='win32')spawn('explorer.exe',[origin+'/presenter'],{windowsHide:true}).unref();
});
process.once('SIGINT',()=>{server.close();server.closeAllConnections();database.close();});
