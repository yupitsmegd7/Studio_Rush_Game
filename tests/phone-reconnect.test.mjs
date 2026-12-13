import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {setImmediate as flush} from 'node:timers/promises';
import {runInNewContext} from 'node:vm';

const app=readFileSync(new URL('../ui/app.js',import.meta.url),'utf8');

// Run the real client on a simulated phone without AbortSignal.timeout.
// Advance network timers explicitly, leaving animation ticks out of the test.
async function phone(path='/play?room=test') {
  const timers=new Map(),storage=new Map(),events={},streams=[],joins=[],notices=[];
  const location=new URL(path,'https://studio.example');
  location.assign=url=>{location.href=new URL(url,location).href};
  const device={location,streams,joins,notices,reads:0,online:true};
  const notice={
    get textContent(){return notices.at(-1)||''},
    set textContent(text){notices.push(text)}
  };
  const root={classList:{toggle(){}},dataset:{},querySelector:()=>null};
  const listen=(type,fn)=>{events[type]=fn};
  const document={addEventListener:listen,visibilityState:'visible',querySelector:()=>null,
    getElementById:id=>id==='app'?root:id==='notice'?notice:null};
  class EventSource {
    constructor(){streams.push(this)}
    addEventListener(type,fn){this['on'+type]=fn}
    close(){this.closed=true}
  }
  let now=0,id=0;
  const clock=()=>1700000000000+now;
  const context={
    URL,URLSearchParams,AbortSignal:{},AbortController,EventSource,location,document,crypto,
    navigator:{get onLine(){return device.online}},addEventListener:listen,
    sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    FormData:class {constructor(form){return form.fields}},
    performance:{now:()=>now},Date:class extends Date {static now(){return clock()}},
    setInterval(){},setTimeout(fn,ms=0){timers.set(++id,{fn,at:now+ms});return id},
    clearTimeout:key=>timers.delete(key),
    renderView(model){device.view={connected:model.connected,state:model.state};return ''},
    async fetch(url,options){
      if(!device.online)throw new TypeError('offline');
      const route=new URL(url,location).pathname;
      let payload={status:'ok'};
      if(route==='/api/state'){
        payload={room_id:'test',pin:'123456',status:'LOBBY',state_version:++device.reads,
          server_now:clock(),participant_count:device.reads,leaderboard:[],me:{participant_id:'p1'}};
      }
      if(route==='/api/join'){
        joins.push(JSON.parse(options.body));
        if(joins.length===1)throw new TypeError('Lost join confirmation');
        payload={room_id:'test',participant_id:'p1'};
      }
      return new Response(JSON.stringify(payload));
    }
  };
  context.window=context;
  device.event=(name,e={})=>events[name](e);
  device.advance=async ms=>{
    await flush();
    const target=now+ms;
    for(let steps=0;;steps++){
      const next=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if(!next||next[1].at>target)break;
      assert(steps<100,'runaway retry loop');
      timers.delete(next[0]);now=next[1].at;
      next[1].fn();
      await flush();
    }
    now=target;
  };
  runInNewContext(app,context,{filename:'ui/app.js'});
  await flush();
  return device;
}

test('an older phone can sync and keep polling when the live stream fails',async()=>{
  const p=await phone();
  assert.equal(p.view.state?.status,'LOBBY');
  assert.equal(p.streams.length,1);
  p.streams[0].onerror();
  await p.advance(8500);
  assert(p.reads>=3,'polling should keep the lobby up to date');
  assert.equal(p.view.state.participant_count,p.reads);
  assert.equal(p.view.connected,true);
  assert(!p.notices.some(text=>/connection interrupted/i.test(text)));
});

test('a successful same-phase sync clears the offline warning',async()=>{
  const p=await phone();
  p.online=false;p.event('offline');
  await p.advance(2000);
  assert.match(p.notices.at(-1)||'',/connection interrupted|offline|reconnecting/i);
  p.online=true;p.event('online');
  await p.advance(1000);
  assert(p.reads>=2);
  assert.equal(p.view.state.status,'LOBBY');
  assert.equal(p.view.connected,true);
  assert.equal(p.notices.at(-1),'');
});

test('a lost join confirmation retries with the same player key',async()=>{
  const p=await phone('/join?pin=123456');
  const button={};
  const target={dataset:{act:'join'},querySelector:()=>button,
    fields:new Map([['pin','123456'],['nickname','Test'],['avatar','1']])};
  const submitted=p.event('submit',{target,preventDefault(){}});
  await p.advance(8000);
  await submitted;
  assert.equal(p.joins.length,2);
  assert.match(p.joins[0].join_key,/^[a-f0-9]{64}$/);
  assert.deepEqual(p.joins[1],p.joins[0]);
  assert.equal(p.location.pathname+p.location.search,'/play?room=test');
});
