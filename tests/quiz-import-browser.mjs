import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {startTestServer} from './sqlite-server.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch({executablePath:process.env.STUDIO_RUSH_BROWSER_EXECUTABLE||undefined});
const site=await startTestServer();
const errors=[];
async function page(profile,viewport) {
  const context=await browser.newContext({viewport});
  if(profile!==undefined)await context.addCookies([{name:'fixture_session',value:site.tokens[profile],url:site.origin}]);
  const p=await context.newPage();
  p.on('pageerror',err=>errors.push(err.message));
  return p;
}
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const phase=(p,name)=>p.locator('.phase-'+name).waitFor();
async function standings(p,names,scores) {
  await p.waitForFunction(([expected,points])=>{
    const rows=[...document.querySelectorAll('.leaderboard tbody tr')];
    return rows.length===expected.length && rows.every((row,i)=>
      row.querySelector('th').textContent.trim().replace(/ \(you\)$/,'')===expected[i]&&Number(row.lastElementChild.textContent)===points[i]);
  },[names,scores],{timeout:10000});
}
const fileType='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
try {
  const [host,co,mira,aarav,screen]=await Promise.all([page(0),page(1),page(undefined,{width:375,height:740}),page(),page()]);
  await host.goto(site.origin+'/presenter');
  const ready=host.waitForEvent('download');await host.getByRole('link',{name:'Download Excel template'}).click();
  const template=await readFile(await (await ready).path());
  assert.deepEqual(template,await readFile(new URL('../ui/studio-rush-template.xlsx',import.meta.url)));
  let input=host.getByLabel('Import Excel questions');
  await input.setInputFiles({name:'broken.xlsx',mimeType:fileType,buffer:Buffer.from('not a workbook')});
  await host.getByText(/workbook could not be read/).waitFor();
  assert(await button(host,'Create room').isDisabled());
  const file={name:'Quiz.xlsx',mimeType:fileType,buffer:template};
  await input.setInputFiles(file);await host.locator('.import-status').filter({hasText:'1 question'}).waitFor();
  await button(host,'Create room').click();await phase(host,'lobby');
  const join=await host.locator('.join-address').getAttribute('href');
  await Promise.all([co.goto(host.url()),screen.goto(await host.getByRole('link',{name:'Open projector'}).getAttribute('href'))]);
  await co.getByLabel('Import Excel questions').setInputFiles(file);
  await button(co,'Replace room questions').click();
  await co.getByText('1 question ready in this room.').waitFor();
  await Promise.all([[mira,'Mira'],[aarav,'Aarav']].map(async([p,name])=>{
    await p.goto(join);await p.getByLabel('Nickname').fill(name);await button(p,'Join room').click();await phase(p,'lobby');
  }));
  const all=[host,co,mira,aarav,screen];
  await Promise.all(all.map(p=>standings(p,['Aarav','Mira'],[0,0])));
  await button(co,'Start round 1').click();
  await Promise.all(all.map(p=>phase(p,'question_open')));
  await mira.getByRole('heading',{name:'How many options does each Studio Rush question have?'}).waitFor();
  await mira.locator('#choice-2').click();
  await Promise.all(all.map(p=>standings(p,['Mira','Aarav'],[1,0])));
  assert(await aarav.locator('#choice-2').isEnabled());
  await aarav.locator('#choice-2').click();
  await Promise.all(all.map(p=>standings(p,['Mira','Aarav'],[1,1])));
  await aarav.reload();await standings(aarav,['Mira','Aarav'],[1,1]);
  await button(host,'End room').click();await host.getByRole('dialog').getByRole('button',{name:'Keep playing'}).click();
  await phase(co,'question_open');
  await button(co,'End room').click();await co.getByRole('dialog').getByRole('button',{name:'End room'}).click();
  await Promise.all(all.map(p=>phase(p,'final_results')));
  for(const p of all){
    await standings(p,['Mira','Aarav'],[1,1]);
    assert.equal(await p.getByRole('button',{name:/mark.*distribut/i}).count(),0);
    await p.locator('.results article').getByText('Mira').waitFor();
  }
  await host.getByRole('link',{name:'Export CSV'}).waitFor();
  assert.equal(await mira.getByRole('link',{name:'Export CSV'}).count(),0);
  assert(await mira.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  console.log('PASS real Excel upload and validation, two presenters, two independent players, projector, live ties, reconnect, cancel/end and final results.');
} finally {await browser.close();await site.stop();}
