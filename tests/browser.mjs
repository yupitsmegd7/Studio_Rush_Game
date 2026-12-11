// Run with a local Playwright install and its browser: node tests/browser.mjs chromium [output-dir]
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {startTestServer} from './sqlite-server.mjs';

const require=createRequire(import.meta.url), pw=require('playwright');
const engine=process.argv[2]||'chromium';
assert(['chromium','firefox','webkit'].includes(engine));
const output=resolve(process.argv[3]||('browser-evidence-'+engine));
const questions=JSON.parse(await readFile(new URL('../worker/questions.json',import.meta.url)));
const browser=await pw[engine].launch({
  headless:true,
  ...(process.env.STUDIO_RUSH_BROWSER_EXECUTABLE?{executablePath:process.env.STUDIO_RUSH_BROWSER_EXECUTABLE}:{})
});
const site=await startTestServer(), roles=[], evidence=[],errors=[];
const names=['Jade','Indigo','Coral','Sage','Amber'].map(v=>'QA '+v);
const button=(page,action)=>page.locator('[data-act="'+action+'"]');
const phase=(page,name)=>page.locator('.phase-'+name.toLowerCase()).waitFor({state:'visible',timeout:name==='QUESTION_LOCKED'?38000:12000});
async function open(role,w,h,device) {
  const emulate=device?{...pw.devices[device]}:{};
  // Firefox supports touch/viewport emulation but doesn't expose Playwright isMobile.
  if(engine==='firefox')delete emulate.isMobile;
  const context=await browser.newContext({...emulate,viewport:{width:w,height:h},deviceScaleFactor:1,acceptDownloads:true});
  const page=await context.newPage();page.setDefaultTimeout(10000);
  page.on('pageerror',err=>errors.push({role,message:err.message}));
  roles.push({role,context,page,viewport:[w,h]});return page;
}
async function capture(name,which=roles.slice(0,3)) {
  await Promise.all(which.map(async({role,page,viewport})=>{
    const geometry=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,height:innerHeight}));
    assert(geometry.scroll<=geometry.width+1,role+' horizontal overflow '+JSON.stringify(geometry));
    const file=name+'-'+role+'.png';
    await page.screenshot({path:join(output,file),animations:'disabled',timeout:10000});
    evidence.push({file,role,viewport,geometry});
  }));
}
async function openPhase(phaseName,pages){await Promise.all(pages.map(p=>phase(p,phaseName)));}
try {
  await mkdir(output,{recursive:true});
  const host=await open('presenter',1366,768), projector=await open('projector',1920,1080);
  const phones=[];
  for(const [role,w,h,d] of [['android',393,851,'Pixel 7'],['iphone',390,844,'iPhone 13'],['tablet',820,1180,'iPad (gen 11)'],['android-small',360,740,'Pixel 5'],['iphone-small',375,667,'iPhone SE']])
    phones.push(await open(role,w,h,d));
  const all=[host,projector,...phones];
  await host.goto(site.origin);await host.getByRole('heading',{name:'Studio Rush'}).waitFor();
  await capture('01-landing',[roles[0]]);
  await host.getByRole('link',{name:'Presenter Access'}).click();
  await host.getByRole('link',{name:'Sign in with ChatGPT'}).waitFor();
  await capture('02-login',[roles[0]]);
  await host.context().addCookies([{name:'fixture_session',value:site.tokens[0],url:site.origin}]);
  await host.reload();
  await host.locator('form[data-act=create]').waitFor();
  assert(await host.locator('[name=allow_repeat]').isChecked());
  await capture('03-create',[roles[0]]);
  await host.getByRole('button',{name:'Create room'}).click();await phase(host,'LOBBY');
  const roomURL=await host.getByRole('link',{name:'Open projector'}).getAttribute('href');
  const joinURL=await host.locator('.join-address').getAttribute('href');
  const pin=new URL(joinURL).searchParams.get('pin');
  await projector.goto(roomURL);await phase(projector,'LOBBY');
  await button(projector,'audio').click();
  await Promise.all(phones.map(async(p,i)=>{
    if(i===1){await p.goto(site.origin+'/join');await p.getByLabel('Game PIN').fill(pin);await p.getByRole('button',{name:'Continue'}).click();}
    else await p.goto(joinURL);
    await p.getByLabel('Nickname').waitFor();
    if(i===0)await capture('04-join',[roles[2]]);
    await p.getByLabel('Nickname').fill(names[i]);
    await p.getByRole('button',{name:'Join room'}).click();
    await phase(p,'LOBBY');
  }));
  const users=site.database.prepare('SELECT id,token_hash FROM participants').all();
  assert.equal(users.length,5);assert.equal(new Set(users.map(v=>v.token_hash)).size,5);
  assert.equal(new Set((await Promise.all(roles.slice(2).map(v=>v.context.cookies()))).map(arr=>arr.find(c=>c.name.startsWith('sr_p_')).value)).size,5);
  await host.getByText('5 connected').waitFor();
  await capture('05-lobby',roles);
  const client=engine==='chromium'?await roles[3].context.newCDPSession(phones[1]):null;
  if(client){await client.send('Network.enable');await client.send('Network.emulateNetworkConditions',{offline:false,latency:350,downloadThroughput:190000,uploadThroughput:70000});}
  for(let n=1;n<=7;n++){
    await button(host,'start').click();
    if(n===1&&await host.locator('.phase-countdown').isVisible())await capture('06-countdown',[roles[0]]);
    await openPhase('QUESTION_OPEN',all);
    if(n===1)await capture('07-question',roles);
    if(n===2){
      await button(host,'void').click();await capture('08-confirm',[roles[0]]);
      await host.getByRole('dialog').getByRole('button',{name:'Void round'}).click();
      await openPhase('VOID',all);await capture('09-void');
      await button(host,'rerun').click();await openPhase('QUESTION_OPEN',all);
    }
    const correct=questions[n-1].correct;
    if(n===1){
      await phones[0].locator('#choice-'+((correct+1)%4)).click();
      await phones[0].getByText(/That answer was incorrect/).waitFor();
      await roles[2].context.setOffline(true);
      await phones[0].getByText(/Connection interrupted/).first().waitFor();
      await capture('10-offline',[roles[2]]);await roles[2].context.setOffline(false);
      await phones[0].reload();await phase(phones[0],'QUESTION_OPEN');assert(await phones[0].locator('#choice-'+correct).isDisabled());
    }
    if(n===3){await host.reload();await phase(host,'QUESTION_OPEN');}
    if(n!==4)await phones[n%5].locator('#choice-'+correct).click();
    else await host.locator('.phase-question_locked').waitFor({state:'visible',timeout:38000});
    await openPhase('QUESTION_LOCKED',all);if(n===1)await capture('11-locked');
    await button(host,'reveal').click();await openPhase('WINNER_REVEAL',all);
    if(n===4){await host.getByRole('heading',{name:'No winner.'}).waitFor();await capture('12-no-winner');}
    if(n===1)await capture('13-winner');
    await button(host,'explain').click();await openPhase('ANSWER_EXPLANATION',all);
    if(n===1)await capture('14-explanation');
    await button(host,'next').click();
    if(n<7){await openPhase('NEXT_ROUND',all);if(n===1)await capture('15-next');}
  }
  await openPhase('FINAL_RESULTS',all);
  assert.equal(await host.locator('.results article').count(),7);await capture('16-final',roles);
  assert.equal(await host.locator('[data-act=distribute]').count(),0);
  assert.equal(await host.locator('.leaderboard tbody tr').count(),5);
  const ready=host.waitForEvent('download');await host.getByRole('link',{name:'Export CSV'}).click();
  const csv=await readFile(await (await ready).path(),'utf8');
  assert.equal(csv.trim().split(/\r?\n/).length,8);assert(csv.includes('QA '));
  assert.equal(errors.length,0,JSON.stringify(errors));
  await writeFile(join(output,'results.json'),JSON.stringify({engine,version:browser.version(),isolatedPlayers:5,passed:true,
    network:client?'Chromium 350 ms / 190000 down / 70000 up, offline and reload':'Offline and reload',evidence},null,2));
  console.log('Verified seven rounds in seven browser contexts; saved '+evidence.length+' screenshots.');
} finally {
  await browser.close();
  await site.stop();
}
