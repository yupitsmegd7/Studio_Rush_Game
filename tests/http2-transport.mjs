// Test-only optional adapter. Per-request sessions stay in private pipes.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function curlTransport(fixture=null){
  const child=spawn('python3',[fileURLToPath(new URL('./http2-transport.py',import.meta.url)),...(fixture?[fixture.origin,fixture.ca]:[])],{stdio:['pipe','pipe','inherit']});
  let sequence=0,closing=false,readyResolve,readyReject;
  const ready=new Promise((ok,no)=>{readyResolve=ok;readyReject=no;});
  const pending=new Map();
  const stats={http_version:'2',transfers:0,new_connections:0,library:null,transport_failures:0,cancelled:0};
  function send(payload){if(!child.stdin.destroyed)child.stdin.write(JSON.stringify(payload)+'\n');}
  function finish(id){const r=pending.get(id);if(!r)return;r.signal?.removeEventListener('abort',r.abort);pending.delete(id);}
  function reject(id,error){const r=pending.get(id);if(!r)return;if(r.open)r.controller.error(error);else r.no(error);finish(id);}
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{
    const m=JSON.parse(line);
    if(m.event==='ready'){stats.library=m.version;readyResolve();return;}
    const r=pending.get(m.id);if(!r)return;
    if(m.event==='headers'){
      if(m.http_version!=='2'){reject(m.id,Error('Peer did not negotiate HTTP/2'));return;}
      r.open=true;stats.transfers++;stats.new_connections+=m.new_connections||0;
      const bodyless=r.method==='HEAD'||[204,205,304].includes(m.status);
      const stream=bodyless?null:new ReadableStream({
        start(c){r.controller=c;},
        cancel(){send({op:'cancel',id:m.id});stats.cancelled++;finish(m.id);}
      });
      r.controller||={close(){},error(){},enqueue(){}};
      r.ok(new Response(stream,{status:m.status,headers:m.headers}));
    } else if(m.event==='body'){r.controller.enqueue(Buffer.from(m.data,'base64'));}
    else if(m.event==='end'){r.controller.close();finish(m.id);}
    else if(m.event==='error'){stats.transport_failures++;const e=new Error(m.message);e.code=m.code;reject(m.id,e);}
  });
  const exited=new Promise(resolve=>{
    child.on('error',e=>{readyReject(e);for(const id of pending.keys())reject(id,e);resolve();});
    child.on('exit',(code,signal)=>{const e=new Error('libcurl helper ended: '+(signal||code));if(!closing)readyReject(e);for(const id of pending.keys())reject(id,e);resolve();});
  });
  await ready;
  function fetchH2(url,opts={}){
    if(closing)return Promise.reject(Error('Transport closed'));
    if(opts.signal?.aborted)return Promise.reject(opts.signal.reason);
    return new Promise((ok,no)=>{
      const id=++sequence,method=opts.method||'GET';
      const abort=()=>{send({op:'cancel',id});stats.cancelled++;reject(id,opts.signal.reason||new DOMException('Aborted','AbortError'));};
      pending.set(id,{ok,no,method,signal:opts.signal,abort,open:false});
      opts.signal?.addEventListener('abort',abort,{once:true});
      send({op:'request',id,url:String(url),method,headers:[...new Headers(opts.headers)],body:opts.body??null});
    });
  }
  return {fetch:fetchH2,stats,async close(){closing=true;send({op:'stop'});child.stdin.end();await exited;}};
}
