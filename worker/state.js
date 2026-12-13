async function action(env,b){
  const room=checkedID(b.room_id), db=env.DB;
  if(db.call){
    if(b.action!=='end'&&(!Number.isSafeInteger(b.state_version)||b.state_version<0))fail(409,'STATE_CHANGED');
    await db.call('action',{room,action:b.action,round_id:b.round_id??null,state_version:b.state_version});
    return json({ok:true});
  }
  const v=await bind(db,'SELECT * FROM live_rooms WHERE id=? AND expires_at>'+NOW,room).first();
  if(!v)fail(404,'ROOM_NOT_FOUND');
  if(b.action==='end') {
    if(v.status==='FINAL_RESULTS')return json({ok:true});
    if((b.round_id??null)!==v.round_id)fail(409,'STATE_CHANGED');
    // Scores and presence can change while a presenter confirms. Only a different round invalidates that decision.
    const [ended]=await db.batch([
      bind(db,`UPDATE rooms SET phase='FINAL_RESULTS',revision=revision+1 WHERE id=? AND phase<>'FINAL_RESULTS'
        AND EXISTS(SELECT 1 FROM live_rooms WHERE id=? AND round_id IS ? AND expires_at>${NOW})`,room,room,v.round_id),
      bind(db,`UPDATE rounds SET closed_at=COALESCE(closed_at,min(deadline_at,${NOW})) WHERE id=? AND changes()>0`,v.round_id)
    ]);
    if(!ended.meta.changes)fail(409,'STATE_CHANGED');
    return json({ok:true});
  }
  // Roster changes can arrive while Start is in flight. Admit it once for the same waiting round.
  const starting=b.action==='start'&&['LOBBY','NEXT_ROUND'].includes(v.status);
  if((b.round_id??null)!==v.round_id||!Number.isSafeInteger(b.state_version)||b.state_version<0||b.state_version>v.state_version||(!starting&&b.state_version!==v.state_version))fail(409,'STATE_CHANGED');
  const guard='EXISTS(SELECT 1 FROM live_rooms WHERE id=? AND '+(starting?'status=? AND round_id IS ?':'state_version=?')+' AND expires_at>'+NOW+')';
  const g=starting?[room,v.status,v.round_id]:[room,v.state_version], sql=[];
  const delay=v.reading_seconds*1000, windowMs=v.answer_seconds*1000;
  const put=(q,...a)=>sql.push(bind(db,q,...a));
  const round=(sets,...args)=>put('UPDATE rounds SET '+sets+' WHERE id=? AND '+guard,...args,v.round_id,...g);
  if(b.action==='start'&&['LOBBY','NEXT_ROUND'].includes(v.status)&&v.current_number<v.question_count){
    const n=v.current_number+1;
    put(`INSERT INTO rounds(room_id,number,id,phase,opened_at,deadline_at) SELECT ?,?,?,'TIMED',${NOW}+?,${NOW}+? WHERE ${guard}`,room,n,id(),delay,delay+windowMs,...g);
    put(`UPDATE rooms SET phase='PLAY',current_number=?,revision=revision+1 WHERE id=? AND ${guard}`,n,room,...g);
  } else if(b.action==='pause'&&['COUNTDOWN','QUESTION_OPEN'].includes(v.status)){
    // PAUSED already blocks the guarded submission INSERT through live_rooms.
    round("phase='PAUSED',closed_at="+NOW);
  } else if(b.action==='resume'&&v.status==='PAUSED'){
    // Shift the effective round clock together. Receipts already recorded keep
    // their original timestamps and durations; future durations exclude pauses.
    round("phase='TIMED',opened_at=opened_at+("+NOW+"-closed_at),deadline_at=deadline_at+("+NOW+"-closed_at),closed_at=NULL");
  } else if(b.action==='reveal'&&v.status==='QUESTION_LOCKED'){
    round("phase='WINNER_REVEAL',closed_at=COALESCE(closed_at,deadline_at)");
  } else if(b.action==='explain'&&v.status==='WINNER_REVEAL'){
    round("phase='ANSWER_EXPLANATION'");
  } else if((b.action==='next'&&v.status==='ANSWER_EXPLANATION')||(b.action==='skip'&&v.status==='VOID')){
    put(`UPDATE rooms SET phase=?,revision=revision+1 WHERE id=? AND ${guard}`,v.current_number===v.question_count?'FINAL_RESULTS':'NEXT_ROUND',room,...g);
  } else if(b.action==='void'&&['COUNTDOWN','QUESTION_OPEN','QUESTION_LOCKED','WINNER_REVEAL','ANSWER_EXPLANATION'].includes(v.status)){
    put(`INSERT INTO void_history SELECT id,room_id,number,winner_id,winning_submission_id,${NOW} FROM rounds WHERE id=? AND ${guard}`,v.round_id,...g);
    // The audit insert admits this operation inside the transaction. Later statements
    // must finish it even if the clock crosses the deadline during the batch.
    const admitted='EXISTS(SELECT 1 FROM void_history WHERE id=? AND room_id=?)';
    put('DELETE FROM submissions WHERE round_id=? AND '+admitted,v.round_id,v.round_id,room);
    put("UPDATE rounds SET phase='VOID',outcome='VOID',winner_id=NULL,winning_submission_id=NULL,closed_at="+NOW+",submission_count=0,distributed=0 WHERE id=? AND phase<>'VOID' AND "+admitted,v.round_id,v.round_id,room);
  } else if(b.action==='rerun'&&v.status==='VOID'){
    round("phase='TIMED',id=?,outcome='NO_WINNER',closed_at=NULL,opened_at="+NOW+"+?,deadline_at="+NOW+"+?",id(),delay,delay+windowMs);
  } else fail(409,'INVALID_TRANSITION');
  const r=await db.batch(sql);if(!r[0].meta.changes)fail(409,'STATE_CHANGED');
  return json({ok:true});
}
async function snapshot(db,room,a) {
  const tick=NOW;
  const bulk=a.role==='stream-players';
  const visibility=bulk||a.role==='player'?0:1000;
  const row=db.call?await db.call('frame',{room,role:a.role,pid:a.pid}):await bind(db,`WITH scores AS (
      SELECT p.id,p.name,p.last_seen,coalesce(t.correct,0) correct,coalesce(t.fastest,0)*2 bonus,
             coalesce(t.correct*10+t.fastest*2,0) points,coalesce(t.elapsed,0) elapsed
      FROM participants p LEFT JOIN score_totals t ON t.participant_id=p.id
      WHERE p.room_id=? AND p.removed=0
    ), ranked AS (
      SELECT *,rank() OVER (ORDER BY points DESC,correct DESC,elapsed ASC) AS place FROM scores
    ) SELECT l.*,${tick} AS server_now,
    (SELECT json_group_array(json_object('id',id,'name',name,'correct',correct,'bonus',bonus,'points',points,'response_ms',elapsed,'place',place,'online',last_seen>${tick}-45000))
      FROM (SELECT * FROM ranked ORDER BY place,name COLLATE NOCASE,id)) AS leaderboard,
    (SELECT COUNT(*) FROM participants WHERE room_id=l.id AND removed=0) AS participant_count,
    (SELECT COUNT(*) FROM participants WHERE room_id=l.id AND removed=0 AND last_seen>${tick}-45000) AS connected_count,
    (SELECT json_group_array(json_object('participant_id',id,'name',name,'avatar',avatar)) FROM
      (SELECT id,name,avatar FROM participants WHERE room_id=l.id AND l.phase='LOBBY' AND removed=0 ORDER BY last_seen DESC,id LIMIT ${visibility})) AS roster,
    (SELECT name FROM participants WHERE id=l.winner_id) AS winner_name,
    wr.accepted_at AS winning_time,wr.response_time_ms AS winning_duration,
    q.question_id AS custom_id,q.topic,q.prompt,q.options,q.correct,q.explanation,
    (SELECT ${bulk?'json_group_array(':''}json_object('participant_id',p.id,'nickname',p.name,'avatar',p.avatar,'removed',p.removed,
      'submission',(SELECT h.result FROM submissions s JOIN receipts h ON h.participant_id=s.participant_id AND h.request_key=s.request_key WHERE s.round_id=l.round_id AND s.participant_id=p.id),
      'wins',(SELECT count(*) FROM rounds g WHERE g.room_id=l.id AND g.winner_id=p.id))${bulk?')':''}
      FROM participants p WHERE ${bulk?'p.removed=0':'p.id=?'} AND p.room_id=l.id) AS personal
    FROM live_rooms l LEFT JOIN room_questions q ON q.room_id=l.id AND q.number=l.current_number
    LEFT JOIN submissions w ON w.id=l.winning_submission_id
    LEFT JOIN receipts wr ON wr.participant_id=w.participant_id AND wr.request_key=w.request_key
    WHERE l.id=? AND l.expires_at>${tick}`,room,...(bulk?[]:[a.pid||'']),room).first();
  if(!row)fail(404,'ROOM_NOT_FOUND');
  const decode=value=>typeof value==='string'?JSON.parse(value):value;
  const me=bulk?null:decode(row.personal||'null');
  if(a.role==='player'&&(!me||me.removed))fail(403,'REMOVED');
  const {id:room_id,pin,round_id,current_number:round_number,status,state_version,server_now,opened_at,closed_at,deadline_at,participant_count,connected_count}=row;
  const result={room_id,pin,round_id,round_number,status,state_version,server_now,opened_at,closed_at,deadline_at,participant_count,connected_count,
    question_count:row.question_count,reading_seconds:row.reading_seconds,answer_seconds:row.answer_seconds,leaderboard:decode(row.leaderboard),
    submission_count:row.submission_count||0,allow_repeat:!!row.allow_repeat,participants:decode(row.roster),me,winner:null,question:null};
  if(a.role==='host')result.projector_token=row.projector_token;
  if(['COUNTDOWN','QUESTION_OPEN','QUESTION_LOCKED','WINNER_REVEAL','ANSWER_EXPLANATION'].includes(status)){
    const q=row.custom_id?{...row,id:row.custom_id,options:decode(row.options)}:QUESTIONS[round_number-1];
    result.question={id:q.id,topic:q.topic,prompt:q.prompt,options:q.options};
    if(status==='ANSWER_EXPLANATION'){result.question.correct=q.correct;result.question.explanation=q.explanation;}
  }
  if(['WINNER_REVEAL','ANSWER_EXPLANATION'].includes(status)&&row.winner_id){
    result.winner={participant_id:row.winner_id,display_name:row.winner_name,response_time_ms:row.winning_duration,accepted_at:row.winning_time};
  }
  if(status==='FINAL_RESULTS')result.results=await results(db,room);
  if(bulk)return {state:result,sessions:row.sessions,players:new Map(decode(row.personal).map(p=>[p.participant_id,p]))};
  return result;
}
async function results(db,room){
 if(db.call)return db.call('results',{room});
 const list=await bind(db,`SELECT g.number AS round_number,g.winner_id AS winner_participant_id,p.name AS winner_display_name,
 h.accepted_at AS authoritative_submitted_at,h.response_time_ms AS response_duration_ms,q.question_id,q.topic,
 g.outcome,CASE WHEN g.winner_id IS NULL THEN 'not_applicable' WHEN g.distributed=1 THEN 'distributed' ELSE 'pending' END AS prize_distribution_status
 FROM rounds g LEFT JOIN participants p ON g.winner_id=p.id LEFT JOIN submissions w ON w.id=g.winning_submission_id
 LEFT JOIN receipts h ON h.participant_id=w.participant_id AND h.request_key=w.request_key
 LEFT JOIN room_questions q ON q.room_id=g.room_id AND q.number=g.number WHERE g.room_id=? ORDER BY g.number`,room).all();
 return list.results.map(r=>({...r,room_id:room,question_id:r.question_id??QUESTIONS[r.round_number-1]?.id,topic:r.topic??QUESTIONS[r.round_number-1]?.topic}));
}
function exportCSV(rows){
  const fields=['room_id','round_number','question_id','winner_participant_id','winner_display_name','authoritative_submitted_at','response_duration_ms','prize_distribution_status'];
  const safe=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  return [fields.join(','),...rows.map(r=>fields.map(k=>safe(k==='authoritative_submitted_at'&&r[k]!=null?new Date(r[k]).toISOString():r[k])).join(','))].join('\r\n')+'\r\n';
}
async function touch(db,room,a){
  if(!a.pid||Date.now()-a.lastSeen<10000)return;
  if(db.call)await db.batch('touch',room,{pid:a.pid});
  else await participantWrite(db,[bind(db,'UPDATE participants SET last_seen='+NOW+' WHERE id=? AND room_id=? AND removed=0 AND last_seen<'+NOW+'-10000',a.pid,room)]);
  a.lastSeen=Date.now();
}
// actor() has already authorized this read. Presence is only an online indicator.
// Coalesce poll and stream writes and keep a slow database off the response path.
const presence=new Map();
function refreshPresence(db,room,a,ctx){
  const now=Date.now();
  if(!a.pid||now-a.lastSeen<10000)return;
  const key=room+':'+a.pid;
  if(presence.get(key)>now)return;
  if(presence.size>2000)for(const [k,until] of presence)if(until<=now)presence.delete(k);
  presence.set(key,Infinity);
  const task=touch(db,room,a).then(()=>{
    presence.set(key,Date.now()+10000);
  },error=>{
    if(error.status===403||error.status===404)a.denied=true;
    presence.set(key,Date.now()+5000+Math.random()*3000);
  });
  ctx?.waitUntil?.(task);
}
const revisions=new Map();
async function revision(db,room){
  const entry=revisions.get(room),now=Date.now();
  if(entry&&entry.until>now)return entry.value;
  if(revisions.size>128)revisions.clear();
  const value=db.call?db.call('revision',{room}):bind(db,`SELECT state_version FROM live_rooms WHERE id=? AND expires_at>${NOW}`,room).first();
  const pending={until:now+180,value};
  revisions.set(room,pending);
  try{return await value;}catch(e){if(revisions.get(room)===pending)revisions.delete(room);throw e;}
}
// Build one consistent standings/receipt snapshot for listeners sharing a room and revision.
const playerFrames=new Map();
async function eventSnapshot(db,room,a,version) {
  if(a.role!=='player')return snapshot(db,room,a);
  const now=Date.now();
  let frame=playerFrames.get(room);
  if(!frame||frame.version!==version||frame.until<=now){
    if(playerFrames.size>128)playerFrames.clear();
    frame={version,until:now+200,value:snapshot(db,room,{role:'stream-players'})};
    playerFrames.set(room,frame);
  }
  const {state,players}=await frame.value;
  const me=players.get(a.pid);
  // A new join can land between a shared frame and this listener opening its stream.
  if(!me)return snapshot(db,room,a);
  return {...state,me};
}
// The phones only need the leading group and their own row during play.
// The complete table is available at the reveal and in final standings.
function playerView(state,a,url){
  const board=state.leaderboard;
  if(a.role!=='player'||url.searchParams.get('compact')!=='1'||board.length<=15||
    ['WINNER_REVEAL','ANSWER_EXPLANATION','FINAL_RESULTS'].includes(state.status))return state;
  return {...state,partial_board:true,leaderboard:board.filter((p,i)=>i<10||p.id===a.pid)};
}
async function events(req,env,room,a,ctx){
  const url=new URL(req.url);
  refreshPresence(env.DB,room,a,ctx);
  const shared=a.role==='player'&&env.feed;
  async function seat(frame){
    const me=frame.players.get(a.pid);
    if(!me)return eventSnapshot(env.DB,room,a,(await revision(env.DB,room))?.state_version);
    return {...frame.state,me};
  }
  const readShared=()=>shared.read(room).catch(()=>null);
  const first=a.initialFrame||(shared?await readShared():null);
  delete a.initialFrame;
  let initial=first?await seat(first):await eventSnapshot(env.DB,room,a),stopped=false;
  const enc=new TextEncoder();
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const stream=new ReadableStream({
    async start(controller){
      try{
        const send=s=>controller.enqueue(enc.encode('id: '+s.state_version+'\nevent: state\ndata: '+JSON.stringify(playerView(s,a,url))+'\n\n'));
        let current=initial;initial=null;
        send(current);
        const until=Date.now()+65000+Math.random()*15000;
        let nextTouch=Date.now()+16000+Math.random()*6000;
        let refreshed=Date.now(), heartbeat=refreshed;
        while(Date.now()<until&&!stopped&&!req.signal.aborted){
          const boundary=current.status==='COUNTDOWN'?current.opened_at:current.status==='QUESTION_OPEN'?current.deadline_at+1:null;
          const watchStart=['LOBBY','VOID','NEXT_ROUND','PAUSED'].includes(current.status);
          const interval=(shared?850:watchStart?200:900)+Math.random()*150;
          await pause(boundary&&!shared?Math.min(interval,Math.max(15,boundary-Date.now())):interval);
          if(stopped||req.signal.aborted)break;
          if(a.denied)fail(403,'ROOM_ACCESS_REQUIRED');
          if(a.pid&&Date.now()>=nextTouch){refreshPresence(env.DB,room,a,ctx);nextTouch=Date.now()+16000+Math.random()*6000;}
          const frame=shared?await readShared():null;
          const r=frame?frame.state:await revision(env.DB,room);
          if(!r){controller.enqueue(enc.encode('event: denied\ndata: {}\n\n'));break;}
          if(r.state_version!==current.state_version||(boundary&&Date.now()>=boundary)||Date.now()-refreshed>=10000){
            const next=frame?await seat(frame):await eventSnapshot(env.DB,room,a,r.state_version);
            if(next.state_version<current.state_version||
              (next.state_version===current.state_version&&next.server_now<=current.server_now))continue;
            current=next;send(current);refreshed=Date.now();heartbeat=refreshed;
          }else if(Date.now()-heartbeat>=2200){controller.enqueue(enc.encode('event: heartbeat\ndata: {}\n\n'));heartbeat=Date.now();}
        }
        if(!stopped){controller.enqueue(enc.encode('event: renew\ndata: {}\n\n'));controller.close();}
      }catch(e){if(!stopped){try{if(e.status===403)controller.enqueue(enc.encode('event: denied\ndata: {}\n\n'));controller.close();}catch{}}}
    }, cancel(){stopped=true;}
  });
  return new Response(stream,{headers:{...BASE,'content-type':'text/event-stream','cache-control':'no-store, no-transform','x-accel-buffering':'no'}});
}

