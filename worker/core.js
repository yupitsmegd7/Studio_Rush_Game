const NOW = "CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)";
const DAY = 86400000;
const DEFAULT_KEYS = JSON.stringify(QUESTIONS.map(q => q.correct));
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const id = () => crypto.randomUUID();
function token() { return Array.from(crypto.getRandomValues(new Uint8Array(32)), v=>v.toString(16).padStart(2,'0')).join(''); }
async function hash(s) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))), v=>v.toString(16).padStart(2,'0')).join(''); }
function fail(status,code,dbMs) { throw Object.assign(new Error(code),{status,code,dbMs}); }
function dbTiming(meta) { const ms=meta?.duration;return Number.isFinite(ms)?{'server-timing':'db;dur='+ms.toFixed(3)}:{}; }
function cookie(req,name) { return (req.headers.get('Cookie')||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1)||''; }
function setCookie(name,value,age){return name+'='+value+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+age;}
const bind=(db,q,...args)=>args.length?db.prepare(q).bind(...args):db.prepare(q);
function checkedID(value) { if(typeof value!=='string'||!UUID.test(value))fail(400,'INVALID_ID');return value; }
async function jsonBody(req, maxBytes=4096) {
  if(!/^application\/json(?:;|$)/i.test(req.headers.get('content-type')||''))fail(415,'JSON_REQUIRED');
  const origin=req.headers.get('origin');
  if(origin && origin!==new URL(req.url).origin)fail(403,'ORIGIN_DENIED');
  const reader=req.body?.getReader(); if(!reader)fail(400,'INVALID_BODY');
  let chunks=[],size=0;
  while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>maxBytes){await reader.cancel();fail(413,'TOO_LARGE');}chunks.push(r.value);}
  try {const data=JSON.parse(await new Blob(chunks).text());if(data&&typeof data==='object'&&!Array.isArray(data))return data;}catch{}
  fail(400,'INVALID_BODY');
}
const hostCookie = room => 'sr_h_' + room;
async function hostsRoom(req,db,room) {
  const key=cookie(req,hostCookie(room));
  if(!/^[a-f0-9]{64}$/.test(key))return false;
  if(db.call)return db.call('host',{room,hash:await hash(key)});
  return !!await bind(db,'SELECT room_id FROM room_presenters WHERE room_id=? AND token_hash=?',room,await hash(key)).first();
}
async function requireHost(req,db,room) {
  if(!await hostsRoom(req,db,room))fail(403,'ROOM_ACCESS_REQUIRED');
}
async function hostedRooms(req,db) {
  const keys=(req.headers.get('cookie')||'').split(';').map(s=>s.trim())
    .filter(s=>/^sr_h_[0-9a-f-]{36}=[0-9a-f]{64}$/.test(s)).map(s=>s.split('=')[1]);
  if(!keys.length)return [];
  const hashes=await Promise.all(keys.map(hash));
  if(db.call)return db.call('hosted',{hashes});
  const rows=await bind(db,`SELECT r.id AS room_id,r.pin,r.status,r.current_number AS round_number
    FROM live_rooms r JOIN room_presenters h ON h.room_id=r.id
    WHERE h.token_hash IN (SELECT value FROM json_each(?)) AND r.expires_at>${NOW}
    ORDER BY r.created_at DESC,r.id`,JSON.stringify(hashes)).all();
  return rows.results;
}
async function clean(db) {
  if(db.call)return db.call('clean');
  await db.batch([bind(db,'DELETE FROM rooms WHERE expires_at<='+NOW),
    bind(db,'DELETE FROM host_sessions WHERE expires_at<='+NOW)]);
}
function checkedQuestions(input) {
  try { return validateQuizBank(input); } catch (error) {
    throw Object.assign(new Error(error.message), {status:400, code:'INVALID_QUESTIONS'});
  }
}
function insertQuestions(db,room,questions,guard,args) {
  return bind(db,`INSERT INTO room_questions(room_id,number,question_id,topic,prompt,options,correct,explanation)
    SELECT ?, j.key+1, j.value->>'$.id', j.value->>'$.topic', j.value->>'$.prompt',
           j.value->'$.options', j.value->>'$.correct', j.value->>'$.explanation'
    FROM json_each(?) j WHERE ${guard}`,room,JSON.stringify(questions),...args);
}
async function replaceQuestions(db,b) {
  const room=checkedID(b.room_id), questions=checkedQuestions(b.questions);
  if(!Number.isSafeInteger(b.state_version))fail(400,'INVALID_BODY');
  if(db.call){
    await db.call('replace',{room,questions,version:b.state_version});
    return json({question_count:questions.length});
  }
  const guard="EXISTS(SELECT 1 FROM live_rooms WHERE id=? AND status='LOBBY' AND state_version=? AND expires_at>"+NOW+")";
  const args=[room,b.state_version];
  const changes=await db.batch([
    bind(db,'DELETE FROM room_questions WHERE room_id=? AND '+guard,room,...args),
    insertQuestions(db,room,questions,guard,args),
    bind(db,'UPDATE rooms SET question_count=?,revision=revision+1 WHERE id=? AND '+guard,questions.length,room,...args)
  ]);
  if(!changes[2].meta.changes)fail(409,'STATE_CHANGED');
  return json({question_count:questions.length});
}
async function newRoom(env,b){
  if(typeof b.allow_repeat!=='boolean')fail(400,'CHOOSE_REPEAT_POLICY');
  const questions=b.questions===undefined?null:checkedQuestions(b.questions);
  const {reading_seconds=10,answer_seconds=30}=b;
  if(!Number.isInteger(reading_seconds)||reading_seconds<0||reading_seconds>120||
     !Number.isInteger(answer_seconds)||answer_seconds<1||answer_seconds>600)fail(400,'INVALID_TIMING');
  const hostKey=token(), hostHash=await hash(hostKey);
  await clean(env.DB);
  for(let i=0;i<5;i++){
    const pin=String(100000+crypto.getRandomValues(new Uint32Array(1))[0]%900000),room=id(),projector=token();
    if(env.DB.call){
      const result=await env.DB.call('create',{room,pin,projector,hash:hostHash,repeat:b.allow_repeat,
        reading:reading_seconds,seconds:answer_seconds,questions:questions??QUESTIONS});
      if(result.conflict)continue;
      return json({room_id:room,pin,projector_token:projector},201,{'set-cookie':setCookie(hostCookie(room),hostKey,604800)});
    }
    const queries=[bind(env.DB,'INSERT INTO rooms(id,pin,projector_token,allow_repeat,question_count,reading_seconds,answer_seconds,created_at,expires_at) VALUES(?,?,?,?,?,?,?,'+NOW+','+NOW+'+?) ON CONFLICT(pin) DO NOTHING',room,pin,projector,+b.allow_repeat,questions?.length??QUESTIONS.length,reading_seconds,answer_seconds,7*DAY)];
    if(questions)queries.push(insertQuestions(env.DB,room,questions,'EXISTS(SELECT 1 FROM rooms WHERE id=?)',[room]));
    queries.push(bind(env.DB,'INSERT INTO room_presenters(room_id,token_hash) SELECT id,? FROM rooms WHERE id=?',hostHash,room));
    const [x]=await env.DB.batch(queries);
    if(x.meta.changes)return json({room_id:room,pin,projector_token:projector},201,{'set-cookie':setCookie(hostCookie(room),hostKey,604800)});
  }fail(503,'TRY_AGAIN');
}
// Independent participant writes share short transactions during bursts. Each request's
// SQL statements stay adjacent, so the receipt is read immediately after its own insert.
const writeQueues=new WeakMap();
function participantWrite(db,statements){
  let queue=writeQueues.get(db);
  if(!queue){queue={items:[],running:false};writeQueues.set(db,queue);}
  return new Promise((resolve,reject)=>{
    queue.items.push({statements,resolve,reject});
    if(queue.running)return;
    queue.running=true;
    setTimeout(async()=>{
      try{
        while(queue.items.length){
          const batch=queue.items.splice(0,24);
          try{
            const results=await db.batch(batch.flatMap(item=>item.statements));
            let offset=0;
            for(const item of batch){
              item.resolve(results.slice(offset,offset+item.statements.length));
              offset+=item.statements.length;
            }
          }catch(error){for(const item of batch)item.reject(error);}
        }
      }finally{queue.running=false;}
    },6);
  });
}
const pinLookups=new Map();
function lookupPin(db,pin){
  if(!pinLookups.has(pin)){
    const pending=(db.call?db.call('lookup',{pin}):bind(db,'SELECT id,phase FROM rooms WHERE pin=? AND expires_at>'+NOW,pin).first())
      .finally(()=>pinLookups.delete(pin));
    pinLookups.set(pin,pending);
  }
  return pinLookups.get(pin);
}
async function join(env,b,req){
  if(typeof b.pin!=='string'||!/^\d{6}$/.test(b.pin))fail(400,'INVALID_PIN');
  const name=typeof b.nickname==='string'?b.nickname.trim().normalize('NFC'):'';
  if(!/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._'’-]{0,21}$/u.test(name))fail(400,'INVALID_NICKNAME');
  if(!Number.isInteger(b.avatar)||b.avatar<0||b.avatar>5)fail(400,'INVALID_AVATAR');
  const room=await lookupPin(env.DB,b.pin);
  if(!room)fail(404,'ROOM_NOT_FOUND');
  const oldKey=cookie(req,'sr_p_'+room.id);
  if(oldKey&&env.DB.call){
    try{
      const p=await env.DB.batch('actor',room.id,{hash:await hash(oldKey)});
      return json({room_id:room.id,participant_id:p.id});
    }catch(e){if(e.code!=='ROOM_ACCESS_REQUIRED')throw e;}
  }
  if(oldKey&&!env.DB.call){const p=await bind(env.DB,'SELECT id,removed FROM participants WHERE room_id=? AND token_hash=?',room.id,await hash(oldKey)).first();if(p?.removed)fail(403,'REMOVED');if(p)return json({room_id:room.id,participant_id:p.id});}
  if(b.join_key!==undefined&&(typeof b.join_key!=='string'||!/^[0-9a-f]{64}$/.test(b.join_key)))fail(400,'INVALID_BODY');
  const key=b.join_key??token(),pid=id(),tokenHash=await hash(key);
  if(env.DB.call){
    const start=performance.now();
    const player=await env.DB.batch('join',room.id,{pid,hash:tokenHash,name,avatar:b.avatar});
    return json({room_id:room.id,participant_id:player.id},player.prior?200:201,{
      ...dbTiming({duration:performance.now()-start}),'set-cookie':setCookie('sr_p_'+room.id,key,604800)});
  }
  const [x]=await participantWrite(env.DB,[bind(env.DB,`INSERT INTO participants(id,room_id,token_hash,name,avatar,last_seen) SELECT ?,id,?,?,?,${NOW} FROM rooms WHERE id=? AND phase='LOBBY' AND expires_at>${NOW} ON CONFLICT DO NOTHING`,pid,tokenHash,name,b.avatar,room.id)]);
  if(!x.meta.changes){
    if(b.join_key){
      const prior=await bind(env.DB,'SELECT id,removed FROM participants WHERE room_id=? AND token_hash=?',room.id,tokenHash).first();
      if(prior?.removed)fail(403,'REMOVED');
      if(prior)return json({room_id:room.id,participant_id:prior.id},200,{'set-cookie':setCookie('sr_p_'+room.id,key,604800)});
    }
    fail(409,room.phase==='LOBBY'?'NAME_TAKEN':'JOIN_CLOSED');
  }
  return json({room_id:room.id,participant_id:pid},201,{...dbTiming(x.meta),'set-cookie':setCookie('sr_p_'+room.id,key,604800)});
}
async function actor(req,env,room,url,participantOnly=false,streamRead=false){
  if(!participantOnly){
    const t=url.searchParams.get('projector');
    if(t){const row=env.DB.call?await env.DB.call('projector',{room,token:t}):await bind(env.DB,'SELECT id FROM rooms WHERE id=? AND projector_token=? AND expires_at>'+NOW,room,t).first();if(!row)fail(403,'ROOM_ACCESS_REQUIRED');return {role:'projector'};}
    const role=url.searchParams.get('role');
    if(role==='host'){await requireHost(req,env.DB,room);return {role:'host'};}
    if(role!=='player'&&await hostsRoom(req,env.DB,room))return {role:'host'};
  }
  const key=cookie(req,'sr_p_'+room);
  if(!key)fail(403,'ROOM_ACCESS_REQUIRED');
  const tokenHash=await hash(key);
  // The encrypted room feed carries a separate, server-only membership index.
  // Writes still authorize against the live player row in Postgres.
  if(streamRead&&env.feed&&env.DB.provider==='neon'){
    const frame=await env.feed.read(room).catch(()=>null);
    const session=frame?.sessions?.[tokenHash];
    if(session&&frame.players.has(session[0])&&Date.now()-frame.state.server_now<3500)
      return {role:'player',pid:session[0],lastSeen:session[1],initialFrame:frame};
  }
  const p=env.DB.call?await env.DB.batch('actor',room,{hash:tokenHash}):await bind(env.DB,'SELECT p.id,p.removed,p.last_seen FROM participants p JOIN rooms r ON r.id=p.room_id WHERE r.id=? AND p.token_hash=? AND r.expires_at>'+NOW,room,tokenHash).first();
  if(!p||p.removed)fail(403,p?.removed?'REMOVED':'ROOM_ACCESS_REQUIRED');
  return {role:'player',pid:p.id,tokenHash,lastSeen:p.last_seen};
}
async function submit(req,env,b,url){
  const room=checkedID(b.room_id),rid=checkedID(b.round_id),key=checkedID(b.idempotency_key);
  if(!Number.isInteger(b.answer)||b.answer<0||b.answer>3)fail(400,'INVALID_ANSWER');
  if('participant_id' in b||'accepted_at' in b||'winner_id' in b)fail(400,'UNEXPECTED_FIELD');
  const session=cookie(req,'sr_p_'+room);
  if(!session)fail(403,'ROOM_ACCESS_REQUIRED');
  const tokenHash=await hash(session);
  if(env.DB.call){
    const start=performance.now();
    const receipt=await env.DB.batch('submit',room,{key,round:rid,hash:tokenHash,answer:b.answer});
    return json(receipt,200,dbTiming({duration:performance.now()-start}));
  }
  const query=`INSERT INTO submissions(id,room_id,round_number,round_id,participant_id,request_key,answer,is_correct,accepted_at)
    SELECT ?,v.id,v.current_number,v.round_id,p.id,?,?,CASE WHEN ?=COALESCE(q.correct,json_extract(?,'$['||(v.current_number-1)||']')) THEN 1 ELSE 0 END,${NOW}
    FROM live_rooms v JOIN participants p ON p.room_id=v.id
    LEFT JOIN room_questions q ON q.room_id=v.id AND q.number=v.current_number
    WHERE v.id=? AND v.round_id=? AND v.status='QUESTION_OPEN' AND v.expires_at>${NOW} AND p.token_hash=? AND p.removed=0
    AND NOT EXISTS(SELECT 1 FROM receipts h WHERE h.participant_id=p.id AND h.request_key=?)
    ON CONFLICT(room_id,round_number,participant_id) DO NOTHING`;
  const [claim,last,state]=await participantWrite(env.DB,[bind(env.DB,query,id(),key,b.answer,b.answer,DEFAULT_KEYS,room,rid,tokenHash,key),
    bind(env.DB,'SELECT h.result,h.accepted_at,h.response_time_ms,h.round_id FROM receipts h JOIN participants p ON p.id=h.participant_id WHERE p.room_id=? AND p.token_hash=? AND p.removed=0 AND h.request_key=? AND h.room_id=?',room,tokenHash,key,room),
    bind(env.DB,'SELECT v.status,v.round_id,p.removed FROM live_rooms v JOIN participants p ON p.room_id=v.id WHERE v.id=? AND p.token_hash=? AND v.expires_at>'+NOW,room,tokenHash)]);
  const receipt=last.results[0];if(receipt){if(receipt.round_id!==rid)fail(409,'KEY_REUSED');return json(receipt,200,dbTiming(claim.meta));}
  const s=state.results[0];if(!s||s.removed)fail(403,s?.removed?'REMOVED':'ROOM_ACCESS_REQUIRED');
  if(s.round_id!==rid||s.status!=='QUESTION_OPEN')fail(409,'ROUND_CLOSED',claim.meta?.duration);
  fail(409,'ALREADY_SUBMITTED',claim.meta?.duration);
}

