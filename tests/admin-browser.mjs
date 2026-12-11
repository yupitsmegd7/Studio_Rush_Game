// Two isolated test identities at the same gateway boundary used in production.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {startTestServer} from './sqlite-server.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const bank=JSON.parse(await readFile(new URL('../worker/questions.json',import.meta.url)));
const browser=await chromium.launch({executablePath:process.env.STUDIO_RUSH_BROWSER_EXECUTABLE || undefined});
const site=await startTestServer();
const button=(page,label)=>page.getByRole('button',{name:label,exact:true});
async function session(profile) {
  const context=await browser.newContext();
  if(profile!==undefined) await context.addCookies([{name:'fixture_session',value:site.tokens[profile],url:site.origin}]);
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  return page;
}
async function phase(page,status) { await page.locator('.phase-'+status.toLowerCase()).waitFor(); }
async function desk(page) { await page.goto(site.origin+'/presenter'); }
async function csv(page) {
  const downloaded=page.waitForEvent('download');
  await page.getByRole('link',{name:'Export CSV'}).click();
  return readFile(await (await downloaded).path(),'utf8');
}
try {
  const [first,second,player,unlisted]=await Promise.all([session(0),session(1),session(),session(2)]);
  await Promise.all([desk(first),desk(second),desk(unlisted),desk(player)]);
  await player.getByRole('link',{name:'Sign in with ChatGPT'}).waitFor();
  await unlisted.getByRole('link',{name:'Switch account'}).waitFor();
  for (const [i,page] of [first,second].entries()) {
    await page.getByText('Signed in as '+site.accounts[i],{exact:false}).waitFor();
    await button(page,'Create room').click();
    await phase(page,'lobby');
  }
  const secondRoom=second.url();
  const join=await first.locator('.join-address').getAttribute('href');
  const pin=new URL(join).searchParams.get('pin');
  await desk(first);
  await first.getByRole('link',{name:'Room '+new URL(await second.locator('.join-address').getAttribute('href')).searchParams.get('pin')}).click();
  assert.equal(first.url(),secondRoom);
  await Promise.all([desk(first),desk(second)]);
  for(const page of [first,second]) await page.getByRole('link',{name:'Room '+pin}).click();
  assert.equal(first.url(),second.url());
  await player.goto(join);
  await player.getByLabel('Nickname').fill('QA Student');
  await button(player,'Join room').click();
  await phase(player,'lobby');
  const rid=new URL(first.url()).searchParams.get('room');
  for (const page of [unlisted,player]) {
    assert.equal((await page.request.get(site.origin+'/api/rooms')).status(),403);
    assert.equal((await page.request.get(site.origin+'/api/export?room_id='+rid)).status(),403);
    for (const path of ['action','distribute','rooms','kick']) {
      assert.equal((await page.request.post(site.origin+'/api/'+path,{data:{room_id:rid}})).status(),403);
    }
  }
  for(let n=0;n<7;n++) {
    const host=n%2?second:first, co=n%2?first:second;
    await button(host,n?'Start next round':'Start round 1').click();
    if(n===0) {
      await phase(host,'countdown');
      await button(host,'Pause round').click();
      await phase(co,'paused');
      await co.reload();
      await phase(co,'paused');
      await button(co,'Resume round').click();
    }
    await Promise.all([phase(host,'question_open'),phase(co,'question_open'),phase(player,'question_open')]);
    if(n===1) {
      await button(host,'Pause round').click();
      await phase(player,'paused');
      const getState=async()=> (await co.request.get(site.origin+'/api/state?role=host&room_id='+rid)).json();
      const stopped=await getState();
      assert.equal(stopped.status,'PAUSED');
      const denied=await player.request.post(site.origin+'/api/submit',{data:{room_id:rid,round_id:stopped.round_id,answer:bank[n].correct,idempotency_key:crypto.randomUUID()}});
      assert.equal(denied.status(),409);
      await phase(co,'paused');
      await button(co,'Resume round').click();
      await phase(player,'question_open');
      const resumed=await getState();
      assert.equal(resumed.round_id,stopped.round_id);
      assert.equal(resumed.deadline_at-resumed.opened_at,30000);
      assert(resumed.deadline_at>stopped.deadline_at);
    }
    await player.locator('#choice-'+bank[n].correct).click();
    await phase(co,'question_locked');
    await button(co,'Reveal winner').click();
    await phase(host,'winner_reveal');
    await button(host,'Show explanation').click();
    await phase(co,'answer_explanation');
    await button(co,n===6?'End game and show results':'Continue').click();
    if(n<6) await Promise.all([phase(first,'next_round'),phase(second,'next_round')]);
  }
  await Promise.all([phase(first,'final_results'),phase(second,'final_results')]);
  const toggle=page=>page.locator('[data-act=distribute][data-round="1"]');
  await toggle(second).click();
  await first.locator('[data-round="1"][data-distributed="false"]').waitFor();
  assert.equal(await csv(first),await csv(second));
  const rows=(await csv(second)).trim().split(/\r?\n/);
  assert.equal(rows.length,8);
  assert(rows[1].includes('distributed') && rows[1].includes('QA Student'));
  await toggle(first).click();
  await second.locator('[data-round="1"][data-distributed="true"]').waitFor();
  assert((await csv(second)).includes('pending'));
  assert.equal(site.database.prepare('SELECT count(*) AS n FROM rounds WHERE room_id=? AND winner_id IS NOT NULL').get(rid).n,7);
  console.log('PASS two separate presenter sessions, cross-room control, anonymous play, pause in countdown and open question, seven wins, reveal, export and shared distribution updates.');
} finally {
  await browser.close();
  await site.stop();
}
