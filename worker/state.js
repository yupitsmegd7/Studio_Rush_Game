async function action(env,b){
  const room=checkedID(b.room_id), db=env.DB;
  const v=await bind(db,'SELECT * FROM live_rooms WHERE id=? AND expires_at>'+NOW,room).first();
  if(!v)fail(404,'ROOM_NOT_FOUND');
  if((b.round_id??null)!==v.round_id||!Number.isSafeInteger(b.state_version)||b.state_version!==v.state_version)fail(409,'STATE_CHANGED');
  const guard='EXISTS(SELECT 1 FROM live_rooms WHERE id=? AND state_version=? AND expires_at>'+NOW+')';
  const g=[room,v.state_version], sql=[];
  const put=(q,...a)=>sql.push(bind(db,q,...a));
  const round=(sets,...args)=>put('UPDATE rounds SET '+sets+' WHERE id=? AND '+guard,...args,v.round_id,...g);
  if(b.action==='start'&&['LOBBY','NEXT_ROUND'].includes(v.status)&&v.current_number<7){
    const n=v.current_number+1;
    put(`INSERT INTO rounds(room_id,number,id,phase,opened_at,deadline_at) SELECT ?,?,?,'TIMED',${NOW}+3000,${NOW}+33000 WHERE ${guard}`,room,n,id(),...g);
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
    put(`UPDATE rooms SET phase=?,revision=revision+1 WHERE id=? AND ${guard}`,v.current_number===7?'FINAL_RESULTS':'NEXT_ROUND',room,...g);
  } else if(b.action==='void'&&['COUNTDOWN','QUESTION_OPEN','QUESTION_LOCKED','WINNER_REVEAL','ANSWER_EXPLANATION'].includes(v.status)){
    put(`INSERT INTO void_history SELECT id,room_id,number,winner_id,winning_submission_id,${NOW} FROM rounds WHERE id=? AND ${guard}`,v.round_id,...g);
    // The audit insert admits this operation inside the transaction. Later statements
    // must finish it even if the clock crosses the deadline during the batch.
    const admitted='EXISTS(SELECT 1 FROM void_history WHERE id=? AND room_id=?)';
    put('DELETE FROM submissions WHERE round_id=? AND '+admitted,v.round_id,v.round_id,room);
    put("UPDATE rounds SET phase='VOID',outcome='VOID',winner_id=NULL,winning_submission_id=NULL,closed_at="+NOW+",submission_count=0,distributed=0 WHERE id=? AND phase<>'VOID' AND "+admitted,v.round_id,v.round_id,room);
  } else if(b.action==='rerun'&&v.status==='VOID'){
    round("phase='TIMED',id=?,outcome='NO_WINNER',closed_at=NULL,opened_at="+NOW+"+3000,deadline_at="+NOW+"+33000",id());
  } else fail(409,'INVALID_TRANSITION');
  const r=await db.batch(sql);if(!r[0].meta.changes)fail(409,'STATE_CHANGED');
  return json({ok:true});
}
async function snapshot(db,room,a) {
  const tick=NOW;
  const visibility=a.role==='player'?0:300;
  const row=await bind(db,`SELECT l.*,${tick} AS server_now,
    (SELECT COUNT(*) FROM participants WHERE room_id=l.id AND removed=0) AS participant_count,
    (SELECT COUNT(*) FROM participants WHERE room_id=l.id AND removed=0 AND last_seen>${tick}-45000) AS connected_count,
    (SELECT json_group_array(json_object('participant_id',id,'name',name,'avatar',avatar)) FROM
      (SELECT id,name,avatar FROM participants WHERE room_id=l.id AND l.phase='LOBBY' AND removed=0 ORDER BY last_seen DESC,id LIMIT ${visibility})) AS roster,
    (SELECT name FROM participants WHERE id=l.winner_id) AS winner_name,
    (SELECT json_object('participant_id',p.id,'nickname',p.name,'avatar',p.avatar,'removed',p.removed,
      'submission',(SELECT CASE WHEN s.is_correct THEN 'WON' ELSE 'INCORRECT' END FROM submissions s WHERE s.round_id=l.round_id AND s.participant_id=p.id),
      'wins',(SELECT count(*) FROM rounds g WHERE g.room_id=l.id AND g.winner_id=p.id))
      FROM participants p WHERE p.id=? AND p.room_id=l.id) AS personal
    FROM live_rooms l WHERE l.id=? AND l.expires_at>${tick}`,a.pid||'',room).first();
  if(!row)fail(404,'ROOM_NOT_FOUND');
  const me=JSON.parse(row.personal||'null');
  if(a.role==='player'&&(!me||me.removed))fail(403,'REMOVED');
  const {id:room_id,pin,round_id,current_number:round_number,status,state_version,server_now,opened_at,closed_at,deadline_at,participant_count,connected_count}=row;
  const result={room_id,pin,round_id,round_number,status,state_version,server_now,opened_at,closed_at,deadline_at,participant_count,connected_count,
    submission_count:row.submission_count||0,allow_repeat:!!row.allow_repeat,participants:JSON.parse(row.roster),me,winner:null,question:null};
  if(a.role==='host')result.projector_token=row.projector_token;
  if(['QUESTION_OPEN','QUESTION_LOCKED','WINNER_REVEAL','ANSWER_EXPLANATION'].includes(status)){
    const q=QUESTIONS[round_number-1];result.question={id:q.id,topic:q.topic,prompt:q.prompt,options:q.options};
    if(status==='ANSWER_EXPLANATION'){result.question.correct=q.correct;result.question.explanation=q.explanation;}
  }
  if(['WINNER_REVEAL','ANSWER_EXPLANATION'].includes(status)&&row.winner_id){
    result.winner={participant_id:row.winner_id,display_name:row.winner_name,response_time_ms:closed_at-opened_at,accepted_at:closed_at};
  }
  if(status==='FINAL_RESULTS')result.results=await results(db,room);
  return result;
}
async function results(db,room){
 const list=await bind(db,`SELECT g.number AS round_number,g.winner_id AS winner_participant_id,p.name AS winner_display_name,
 CASE WHEN g.winner_id IS NOT NULL THEN g.closed_at END AS authoritative_submitted_at,
 CASE WHEN g.winner_id IS NOT NULL THEN g.closed_at-g.opened_at END AS response_duration_ms,
 g.outcome,CASE WHEN g.winner_id IS NULL THEN 'not_applicable' WHEN g.distributed=1 THEN 'distributed' ELSE 'pending' END AS prize_distribution_status FROM rounds g LEFT JOIN participants p ON g.winner_id=p.id WHERE g.room_id=? ORDER BY g.number`,room).all();
 return list.results.map(r=>({...r,room_id:room,question_id:QUESTIONS[r.round_number-1].id,topic:QUESTIONS[r.round_number-1].topic}));
}
function exportCSV(rows){
  const fields=['room_id','round_number','question_id','winner_participant_id','winner_display_name','authoritative_submitted_at','response_duration_ms','prize_distribution_status'];
  const safe=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
  return [fields.join(','),...rows.map(r=>fields.map(k=>safe(k==='authoritative_submitted_at'&&r[k]!=null?new Date(r[k]).toISOString():r[k])).join(','))].join('\r\n')+'\r\n';
}
async function touch(db,room,a){
  if(a.pid) await bind(db,'UPDATE participants SET last_seen='+NOW+' WHERE id=? AND room_id=? AND removed=0 AND last_seen<'+NOW+'-10000',a.pid,room).run();
}
const revisions=new Map();
async function revision(db,room){
  const entry=revisions.get(room),now=Date.now();
  if(entry&&entry.until>now)return entry.value;
  if(revisions.size>128)revisions.clear();
  const value=await bind(db,`SELECT state_version FROM live_rooms WHERE id=? AND expires_at>${NOW}`,room).first();
  revisions.set(room,{until:now+180,value});return value;
}
async function events(req,env,room,a){
  await touch(env.DB,room,a);
  let initial=await snapshot(env.DB,room,a),stopped=false;
  const enc=new TextEncoder();
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const stream=new ReadableStream({
    async start(controller){
      try{
        const send=s=>controller.enqueue(enc.encode('id: '+s.state_version+'\nevent: state\ndata: '+JSON.stringify(s)+'\n\n'));
        send(initial);
        let last=initial.state_version; initial=null;
        for(let n=0;n<20&&!stopped&&!req.signal.aborted;n++){
          await pause(900+Math.random()*150);
          if(stopped||req.signal.aborted)break;
          const r=await revision(env.DB,room);
          if(!r){controller.enqueue(enc.encode('event: denied\ndata: {}\n\n'));break;}
          if(r.state_version!==last||n===10){
            const s=await snapshot(env.DB,room,a);send(s);last=s.state_version;
          }else if(n%6===5)controller.enqueue(enc.encode(': heartbeat\n\n'));
        }
        if(!stopped){controller.enqueue(enc.encode('event: renew\ndata: {}\n\n'));controller.close();}
      }catch(e){if(!stopped){try{if(e.status===403)controller.enqueue(enc.encode('event: denied\ndata: {}\n\n'));controller.close();}catch{}}}
    }, cancel(){stopped=true;}
  });
  return new Response(stream,{headers:{...BASE,'content-type':'text/event-stream','cache-control':'no-store, no-transform','x-accel-buffering':'no'}});
}

