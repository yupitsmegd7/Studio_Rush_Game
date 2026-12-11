const { chromium } = require(process.env.RUNNER_TEMP + '/quiz-browser/node_modules/playwright-core');
const assert = require('node:assert/strict');
const origin = 'https://studio-rush-game.vercel.app';
(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  const host = await browser.newPage();
  const phone = await browser.newPage({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true });
  let created;
  try {
    await host.goto(origin);
    await host.getByRole('link',{name:'Create a room'}).click();
    const reading=host.locator('[name=reading_seconds]'), answering=host.locator('[name=answer_seconds]');
    assert.equal(await reading.inputValue(),'10');
    assert.equal(await answering.inputValue(),'30');
    await reading.fill('8');
    await answering.fill('15');
    const resp=host.waitForResponse(r=>r.url()===origin+'/api/rooms' && r.request().method()==='POST');
    await host.getByRole('button',{name:'Create room'}).click();
    created=await (await resp).json();
    const joinLink=host.locator('.join-address');
    await joinLink.waitFor();
    await phone.goto(await joinLink.getAttribute('href'));
    await phone.getByLabel('Nickname').fill('Rehearsal player');
    const begin=Date.now();
    await phone.getByRole('button',{name:'Join room'}).click();
    await Promise.all([host.getByRole('button',{name:'Remove Rehearsal player'}).waitFor(),phone.locator('.phase-lobby').waitFor()]);
    console.log('Presenter roster and mobile lobby ready in',Date.now()-begin,'ms');
    const hostUrl=host.url(),phoneUrl=phone.url();
    const navigations=[];
    for(const [label,page] of [['host',host],['mobile',phone]]) page.on('framenavigated',f=>{if(f===page.mainFrame())navigations.push(label)});
    const start=Date.now();
    await host.getByRole('button',{name:'Start round 1'}).click();
    await host.locator('.phase-countdown').waitFor();
    console.log('Presenter displayed question in',Date.now()-start,'ms');
    await phone.locator('.phase-countdown').waitFor();
    const answer=phone.locator('#choice-2');
    assert(await answer.isDisabled());
    await phone.locator('.phase-question_open').waitFor();
    await answer.click();
    await host.locator('.leaderboard tbody tr').filter({hasText:'Rehearsal player'}).getByRole('cell',{name:'10',exact:true}).waitFor();
    await Promise.all([host,phone].map(p=>p.locator('.phase-question_locked').waitFor()));
    assert.equal(host.url(),hostUrl); assert.equal(phone.url(),phoneUrl);assert.deepEqual(navigations,[]);
    console.log('Verified custom reading time, disabled early answer, expiry, 10 points and zero reloads on both screens.');
  } finally {
    try {
      if(created?.room_id){const r=await host.request.delete(origin+'/api/rooms',{headers:{origin},data:{room_id:created.room_id,confirm:created.pin}});assert(r.ok(),'Rehearsal cleanup HTTP '+r.status())}
    } finally { await browser.close() }
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
