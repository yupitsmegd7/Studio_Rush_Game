// Worker policy at the Sites identity boundary. No network or live accounts.
import assert from 'node:assert/strict';
import worker from '../dist/server/index.js';

const env={PRESENTER_EMAILS:'first@example.test,second@example.test',PRESENTER_AUTH_MODE:'shared',PRESENTER_PASSPHRASE_DIGEST:'0'.repeat(64)};
const desk=headers=>worker.fetch(new Request('https://studio.test/api/rooms',{headers}),env,{waitUntil(){}});
for (const fields of [
  {}, {'oai-authenticated-user-id':'id-alone'}, {'oai-authenticated-user-email':'first@example.test'},
  {'oai-authenticated-user-id':'student','oai-authenticated-user-email':'else@example.test'}, {cookie:'sr_host=retired'},
]) {
  assert.equal((await desk(fields)).status,403);
}
const legacy=await worker.fetch(new Request('https://studio.test/api/login',{
  method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({passphrase:'retired'}),
}),env,{waitUntil(){}});
assert.equal(legacy.status,403);
assert.equal(legacy.headers.has('set-cookie'),false);
console.log('PASS denied incomplete identity, unrelated account and retired credentials.');
