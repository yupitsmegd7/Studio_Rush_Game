import {chromium,webkit,devices,request} from 'playwright';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
const baseURL='https://studio-rush-game.vercel.app';
let cookie='';
async function api(method,path,{data}={}){
  const r=await fetch(baseURL+path,{method,headers:{cookie,origin:baseURL,...(data?{'content-type':'application/json'}:{})},body:data&&JSON.stringify(data)});
  const c=r.headers.get('set-cookie');
  if(c)cookie=c.split(';')[0];
  if(!r.ok)console.log('PHONE host',method,path.split('?')[0],r.status);
  return {status:()=>r.status,ok:()=>r.ok,json:()=>r.json(),text:()=>r.text()};
}
const presenter={get:api.bind(null,'GET'),post:api.bind(null,'POST'),delete:api.bind(null,'DELETE'),dispose(){}};
const phoneBrowsers=[];
let room;
const views=[];
try {
  const boot=await presenter.get('/app.js');
  assert(boot.ok()&&(await boot.text()).includes('function joinPlayer('));
  const reply=await presenter.post('/api/rooms',{data:{allow_repeat:true,reading_seconds:3,answer_seconds:45}});
  assert.equal(reply.status(),201);
  room=await reply.json();
  const {pin,room_id}=room;
  async function status(){
    const r=await presenter.get('/api/state?role=host&room_id='+room_id);assert(r.ok());return r.json();
  }
  async function action(action){
    const {round_id,state_version}=await status();
    const r=await presenter.post('/api/action?state=1',{data:{room_id,round_id,state_version,action}});
    assert.equal(r.status(),200);return r.json();
  }
  for(const [engine,device,tag,blocked] of [[chromium,'Pixel 7','Android',true],[webkit,'iPhone 13','iPhone',false]]){
    const browser=await engine.launch();phoneBrowsers.push(browser);
    const context=await browser.newContext({...devices[device],baseURL});
    const page=await context.newPage();page.setDefaultTimeout(19000);
    const view={tag,page,context,states:0,streams:0,errors:[]};views.push(view);
    page.on('pageerror',e=>{console.log('PHONE page error',tag,e.name);view.errors.push(e.name)});
    page.on('response',r=>{const path=new URL(r.url()).pathname;if(r.status()>=400||path==='/api/join')console.log('PHONE',tag,path,r.status());});
    page.on('request',req=>{const path=new URL(req.url()).pathname;if(path==='/api/state')view.states++;if(path==='/api/events')view.streams++});
    if(blocked){
      await page.addInitScript(()=>Object.defineProperty(AbortSignal,'timeout',{value:undefined,configurable:true}));
      await page.route('**/api/events?*',r=>r.abort());
      let dropped=false;
      await page.route('**/api/join',async r=>{
        if(dropped)return r.continue();
        dropped=true;const joined=await r.fetch();assert.equal(joined.status(),201);await r.abort();
      });
    }
    await page.goto('/join?pin='+pin);
    await page.getByLabel('Nickname').fill('Test '+tag);
    await page.getByRole('button',{name:'Join room'}).click();
    try{await page.locator('.phase-lobby').waitFor()}catch(e){console.log('PHONE lobby',tag,new URL(page.url()).pathname,(await page.locator('#notice').textContent())?.slice(0,140));throw e;}
    console.log('PHONE',tag,'joined');
  }
  await wait(2600);
  assert.equal((await status()).participant_count,2);
  assert(views[0].states>=2);assert(views[0].streams>=1);
  for(const v of views)assert(!/interrupted|reconnecting/i.test(await v.page.locator('body').innerText()));
  const offline=views[0];
  await offline.context.setOffline(true);
  await offline.page.getByText(/Connection interrupted/).first().waitFor();
  await offline.context.setOffline(false);
  await offline.page.getByText(/Connection interrupted/).first().waitFor({state:'hidden'});
  assert.equal(await offline.page.locator('.phase-lobby').count(),1);
  console.log('PHONE recovered without refresh');
  await action('start');
  await Promise.all(views.map(async v=>{
    await v.page.locator('#choice-2:enabled').click();
    await v.page.getByText('Your answer is recorded.',{exact:false}).first().waitFor();
    assert(!/interrupted|reconnecting/i.test(await v.page.locator('body').innerText()));
    console.log('PHONE',v.tag,'answer confirmed',v.states,'state requests',v.streams,'stream attempts');
  }));
  const state=await status();
  assert.equal(state.submission_count,2);
  assert.deepEqual(state.leaderboard.map(p=>p.points),[12,10]);
  await action('end');
  for(const v of views){
    await v.page.locator('.phase-final_results').waitFor();
    assert.deepEqual(v.errors,[]);
  }
  console.log('PHONE PASS no duplicate player, both scores and both final screens verified');
} finally {
  if(room){
    const cleanup=await presenter.delete('/api/rooms',{data:{room_id:room.room_id,confirm:room.pin}});
    console.log('PHONE cleanup',cleanup.status());assert(cleanup.ok());
  }
  await Promise.all(phoneBrowsers.map(b=>b.close()));await presenter.dispose();
}