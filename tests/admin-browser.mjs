// Anonymous presenters own their rooms. Two tabs in the creating browser can run a game.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {startTestServer} from './sqlite-server.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const bank=JSON.parse(await readFile(new URL('../worker/questions.json',import.meta.url)));
const browser=await chromium.launch({executablePath:process.env.STUDIO_RUSH_BROWSER_EXECUTABLE || undefined});
const site=await startTestServer();
const button=(page,label)=>page.getByRole('button',{name:label,exact:true});
async function session() {
  const context=await browser.newContext();
  const page=await context.newPage();
  page.setDefaultTimeout(12000);
  return page;
}
async function phase(page,status) { await page.locator('.phase-'+status.toLowerCase()).waitFor({timeout:status==='question_locked'?38000:12000}); }
async function desk(page) { await page.goto(site.origin+'/presenter'); }
async function csv(page) {
  const downloaded=page.waitForEvent('download');
  await page.getByRole('link',{name:'Export CSV'}).click();
  return readFile(await (await downloaded).path(),'utf8');
}
try {
  const [first,unlisted,player]=await Promise.all([session(),session(),session()]);
  await Promise.all([desk(first),desk(unlisted)]);
  for (const page of [first,unlisted]) {
    await button(page,'Create room').click();
    await phase(page,'lobby');
  }
  const join=await first.locator('.join-address').getAttribute('href');
  const pin=new URL(join).searchParams.get('pin');
  const second=await first.context().newPage();
  await desk(second);
  await second.getByRole('link',{name:'Room '+pin}).click();
  await phase(second,'lobby');
  await player.goto(join);
  await player.getByLabel('Nickname').fill('QA Student');
  await button(player,'Join room').click();
  await phase(player,'lobby');
  const rid=new URL(first.url()).searchParams.get('room');
  for (const page of [unlisted,player]) {
    const rooms=await (await page.request.get(site.origin+'/api/rooms')).json();
    assert(!rooms.rooms.some(r=>r.room_id===rid));
    assert.equal((await page.request.get(site.origin+'/api/export?room_id='+rid)).status(),403);
    for (const path of ['action','distribute','kick']) {
      assert.equal((await page.request.post(site.origin+'/api/'+path,{data:{room_id:rid}})).status(),403);
    }
    assert.equal((await page.request.put(site.origin+'/api/questions',{data:{room_id:rid}})).status(),403);
  }
  for(let n=0;n<7;n++) {
    const host=n%2?second:first, co=n%2?first:second;
    await button(host,n?'Start next round':'Start round 1').click();
    await Promise.all([phase(host,'question_open'),phase(co,'question_open'),phase(player,'question_open')]);
    if(n===1) {
      await button(host,'Pause round').click();
      await phase(player,'paused');
      const getState=async()=> (await co.request.get(site.origin+'/api/state?role=host&room_id='+rid)).json();
      const stopped=await getState();
      assert.equal(stopped.status,'PAUSED');
      const denied=await player.evaluate(async packet=>(await fetch('/api/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(packet)})).status,
        {room_id:rid,round_id:stopped.round_id,answer:bank[n].correct,idempotency_key:crypto.randomUUID()});
      assert.equal(denied,409);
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
  assert.equal(await first.locator('[data-act=distribute]').count(),0);
  assert.equal(await second.locator('.leaderboard tbody tr').first().locator('td').last().textContent(),'70');
  assert.equal(await csv(first),await csv(second));
  const rows=(await csv(second)).trim().split(/\r?\n/);
  assert.equal(rows.length,8);
  assert(rows[1].includes('QA Student'));
  assert.equal(site.database.prepare('SELECT count(*) AS n FROM rounds WHERE room_id=? AND winner_id IS NOT NULL').get(rid).n,7);
  console.log('PASS separate presenters, same-browser control, anonymous play, pause/resume, seven wins, standings, reveal and CSV export.');
} finally {
  await browser.close();
  await site.stop();
}
