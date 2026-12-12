'use strict';
(() => {
 const root=document.getElementById('app'),notice=document.getElementById('notice'),u=new URL(location.href);
 const room=u.searchParams.get('room'),page=location.pathname,role=page==='/presenter'?'host':page==='/projector'?'projector':'player';
 const sessionGet=k=>{try{return sessionStorage.getItem(k);}catch{return null;}};
 const sessionPut=(k,v)=>{try{if(v==null)sessionStorage.removeItem(k);else sessionStorage.setItem(k,v);}catch{}};
 const model={page:room?'room':page==='/presenter'?'presenter':page==='/join'?'join':'landing',role,room,pin:u.searchParams.get('pin')||'',avatar:0,nickname:'',rooms:[],connected:true,busy:false,audioEnabled:false,state:null,notice:''};
 const messages={STORAGE_BLOCKED:'The quiz database is temporarily unavailable. Rooms cannot open or accept answers yet.',SERVICE_UNAVAILABLE:'Service temporarily unavailable. Please try again shortly.',INVALID_PIN:'Enter the six-digit room PIN.',ROOM_NOT_FOUND:'That room has expired or the PIN is incorrect.',INVALID_NICKNAME:'Use 1–22 letters, numbers, spaces, apostrophes, dots or hyphens. Start with a letter or number.',NAME_TAKEN:'That nickname is taken. Try another.',JOIN_CLOSED:'The presenter has already started this game.',STATE_CHANGED:'The room just changed. Check the current controls.',ROUND_CLOSED:'This round has closed.',ALREADY_SUBMITTED:'Your first answer is already recorded.',REPEAT_INELIGIBLE:'You already won a round. You can follow along with this room.',REMOVED:'The presenter removed this session from the room.',ROOM_ACCESS_REQUIRED:'This browser needs a valid room session. Join from the event PIN or reopen the projector link.',LOBBY_CLOSED:'The lobby has closed.',INVALID_TRANSITION:'That action is unavailable in the current phase.',NETWORK:'Connection interrupted. Reconnecting…'};
 let source,timer,pollTimer,watchdog,retry=0,failures=0,netEpoch=0,polling=false,audioCtx,anchor=null,uncertainty=Infinity,modalOpen=false;
 const label=e=>messages[e?.code]||e?.message||'Please try again.';
 function announce(s){notice.textContent=s;notice.className=s?'banner live-notice':'';}
 function draw(){
   const focused=document.activeElement?.id,boardScroll=root.querySelector('.board-scroll')?.scrollTop;
   const rosterScroll=root.querySelector('.players')?.scrollTop;
   const phase=model.state?.round_id+':'+model.state?.status;
   root.classList.toggle('same-phase',root.dataset.phase===phase);
   root.dataset.phase=phase;
   let display=model;const state=model.state;
   if(role==='player'&&state?.round_id){
     const lastChoice=sessionGet('sr-selection:'+room+':'+state.round_id);
     model.displayAnswer=lastChoice===null?undefined:Number(lastChoice);
   }
   if(role==='projector'&&state?.status==='LOBBY'&&state.participants.length>18){
     const entries=state.participants,offset=18*Math.floor(serverTime()/7000)%entries.length;display={...model,state:{...state,participants:entries.concat(entries).slice(offset,offset+18)}};
   }
   root.innerHTML=window.renderView(display);
   if(rosterScroll&&root.querySelector('.players'))root.querySelector('.players').scrollTop=rosterScroll;
   if(boardScroll && root.querySelector('.board-scroll'))root.querySelector('.board-scroll').scrollTop=boardScroll;
   if(focused)document.getElementById(focused)?.focus({preventScroll:true});
   const badge=document.querySelector('[data-act="audio"]');if(badge)badge.setAttribute('aria-pressed',String(model.audioEnabled));
   tick();
 }
 function randomID(){
   if(crypto.randomUUID)return crypto.randomUUID();
   // Local-network HTTP does not expose randomUUID on all phones.
   const bytes=crypto.getRandomValues(new Uint8Array(16));
   bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
   return Array.from(bytes,(b,i)=>([4,6,8,10].includes(i)?'-':'')+b.toString(16).padStart(2,'0')).join('');
 }
 function pendingKey(){return 'sr-answer:'+room+':'+model.state?.round_id;}
 function pending(){try{return JSON.parse(sessionGet(pendingKey())||'null');}catch{return null;}}
 function pathQuery(){
   const q=new URLSearchParams({room_id:room,role});
   if(role==='player')q.set('compact','1');
   if(role==='projector')q.set('projector',model.projectorToken||'');
   return '?'+q;
 }
 async function api(path,body,method,timeout=12000){
   const r=await fetch('/api/'+path,{method:method||(body===undefined?'GET':'POST'),credentials:'same-origin',cache:'no-store',
     headers:body===undefined?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
   const d=await r.json();
   if(path.startsWith('state?'))d.processingMs=Number(/app;dur=([\d.]+)/.exec(r.headers.get('server-timing')||'')?.[1]||0);
   if(!r.ok)throw Object.assign(new Error(d.detail||messages[d.error]||'The request could not be completed.'),{code:d.error,status:r.status});return d;
 }
 const serverTime=()=>anchor===null?Date.now():anchor.time+performance.now()-anchor.perf;
 function calibrate(server,begin,end){const half=Math.max(0,end-begin)/2;if(!anchor||end-anchor.perf>15000||half<=uncertainty+3){anchor={time:server+half,perf:end};uncertainty=half;}}
 function tone(frequency,duration=.13,delay=0){
   if(!audioCtx||!model.audioEnabled)return;
   const start=audioCtx.currentTime+delay,osc=audioCtx.createOscillator(),gain=audioCtx.createGain();
   osc.type='sine';osc.frequency.value=frequency;gain.gain.setValueAtTime(.0001,start);gain.gain.exponentialRampToValueAtTime(.12,start+.012);gain.gain.exponentialRampToValueAtTime(.0001,start+duration);
   osc.connect(gain);gain.connect(audioCtx.destination);osc.start(start);osc.stop(start+duration+.01);
 }
 let lastCount;
 function tick(){
   const s=model.state;if(!s)return;
   const isCount=s.status==='COUNTDOWN',target=isCount?s.opened_at:s.deadline_at;if(!target)return;
   const ms=Math.max(0,target-serverTime()),sec=Math.ceil(ms/1000);
   // All devices have the same server opening time. A cached stream frame
   // can arrive late. Enable locally and leave acceptance to the server.
   if(role==='player'&&isCount&&!ms&&serverTime()<s.deadline_at&&model.connected){
     model.state={...s,status:'QUESTION_OPEN',state_version:s.state_version+1};
     draw();return;
   }
   const node=document.querySelector('#timer');
   if(node&&['COUNTDOWN','QUESTION_OPEN'].includes(s.status))node.textContent=String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');
   const progress=document.querySelector('#timebar');if(progress)progress.style.transform='scaleX('+Math.min(1,ms/(isCount?s.reading_seconds*1000:s.deadline_at-s.opened_at))+')';
   if(isCount&&lastCount===undefined&&ms>0){lastCount=true;tone(580,.08);}
   if(!ms&&s.status==='QUESTION_OPEN')for(const tile of document.querySelectorAll('[data-act="answer"]'))tile.disabled=true;
 }
 function accept(s){
   const prev=model.state;if(prev&&(s.state_version<prev.state_version||s.state_version===prev.state_version&&s.server_now<prev.server_now))return;
   if(!anchor)anchor={time:s.server_now,perf:performance.now()};
   const visibleChange=!prev||s.state_version!==prev.state_version||s.connected_count!==prev.connected_count||
     (s.leaderboard||[]).some((p,i)=>p.online!==prev.leaderboard?.[i]?.online)||s.me?.submission!==prev.me?.submission||!model.connected;
   model.state=s;model.connected=true;model.busy=sending||hostActing;
   model.joinURL=location.origin+'/join?pin='+s.pin;
   model.qrURL='/qr.svg?pin='+s.pin;
   model.csvURL='/api/export?room_id='+room;
   if(s.projector_token)model.projectorURL=location.origin+'/projector?room='+room+'#'+s.projector_token;
   if(prev?.round_id===s.round_id&&prev?.me?.submission&&s.me&&!s.me.submission&&s.status==='QUESTION_OPEN')s.me.submission=prev.me.submission;
   if(s.me?.submission)sessionPut(pendingKey(),null);
   model.submitting=!!pending()&&s.status==='QUESTION_OPEN';model.pendingAnswer=model.submitting?pending()?.answer:undefined;
   if(prev?.status!==s.status){
     lastCount=undefined;announce('');modalOpen=false;
     if(prev?.status==='LOBBY'&&s.status!=='LOBBY')model.quizImport=null;
     if(s.status==='WINNER_REVEAL'&&s.winner){[440,554.4,659.3,880].forEach((f,i)=>tone(f,.18,.12*i));}
   }
   // Replacing answer buttons mid-tap loses the click when other players submit.
   const choosing=role==='player'&&prev?.round_id===s.round_id&&prev?.status==='QUESTION_OPEN'&&
     s.status==='QUESTION_OPEN'&&!s.me?.submission&&!prev.me?.submission&&!sending&&root.querySelector('[data-act="answer"]:enabled');
   if(visibleChange&&!modalOpen){
     if(choosing){
       const board=root.querySelector('.leaderboard');
       if(board){
         const template=document.createElement('template');
         template.innerHTML=window.renderStandings(s);
         const scroll=board.querySelector('.board-scroll')?.scrollTop||0;
         board.replaceWith(template.content);
         const next=root.querySelector('.board-scroll');if(next)next.scrollTop=scroll;
       }
     }else draw();
   }
 }
 async function sync(){
   const t=performance.now(),s=await api('state'+pathQuery());calibrate(s.server_now,t+s.processingMs,performance.now());accept(s);return s;
 }
 function netError(e){
   if(e?.status===403||e?.status===404){
     source?.close();clearTimeout(timer);clearTimeout(pollTimer);++netEpoch;model.connected=false;model.busy=false;model.submitting=false;
     if(role==='host'&&e.code==='ROOM_ACCESS_REQUIRED'){location.replace('/presenter');return;}
     root.innerHTML=window.renderView({...model,page:'error',errorMessage:label(e)});announce('');return true;
   }
   model.connected=false;announce(e?.code==='STORAGE_BLOCKED'?messages.STORAGE_BLOCKED:messages.NETWORK);return false;
 }
 function poll(epoch){
   if(epoch!==netEpoch||!polling||model.state?.status==='FINAL_RESULTS')return;clearTimeout(pollTimer);
   const delay=!model.connected?5000:role==='host'?750:model.state?.status==='QUESTION_OPEN'||model.state?.status==='COUNTDOWN'?1100:3000;
   pollTimer=setTimeout(async()=>{try{await sync();}catch(e){if(epoch!==netEpoch||netError(e))return;}poll(epoch);},delay+Math.random()*350);
 }
 async function connect(){
   polling=false;const epoch=++netEpoch;clearTimeout(watchdog);clearTimeout(timer);clearTimeout(pollTimer);source?.close();
   try{await sync();if(epoch!==netEpoch)return;announce('');}
   catch(e){if(epoch!==netEpoch||netError(e))return;timer=setTimeout(connect,e.code==="STORAGE_BLOCKED"?16000+Math.random()*5000:Math.min(12000,700*2**Math.min(4,retry++))*(.75+Math.random()*.5));return;}
   if(model.state.status==='FINAL_RESULTS')return;
   if(pending()&&model.state.status==='QUESTION_OPEN'&&role==='player'&&!model.state.me?.submission)void sendAnswer(pending());
   if(role==='host'||!window.EventSource){polling=true;poll(epoch);return;}
   if(failures>=2){polling=true;poll(epoch);}
   const es=source=new EventSource('/api/events'+pathQuery());
   function armWatchdog(){
     clearTimeout(watchdog);
     watchdog=setTimeout(()=>{
       if(epoch===netEpoch&&!polling){polling=true;poll(epoch);}
     },4500+Math.random()*500);
   }
   armWatchdog();
   es.addEventListener('heartbeat',()=>{if(epoch===netEpoch)armWatchdog();});
   es.addEventListener('state',ev=>{if(epoch!==netEpoch)return;try{const s=JSON.parse(ev.data);accept(s);armWatchdog();polling=false;clearTimeout(pollTimer);if(s.status==='FINAL_RESULTS'){es.close();clearTimeout(watchdog);}failures=0;retry=0;announce('');}catch{}});
   es.addEventListener('renew',()=>{es.close();if(epoch===netEpoch)timer=setTimeout(connect,80+Math.random()*300);});
   es.addEventListener('denied',()=>{es.close();if(epoch===netEpoch)connect();});
   es.onerror=()=>{es.close();if(epoch!==netEpoch)return;failures++;netError();if(failures>=2){polling=true;poll(epoch);}timer=setTimeout(connect,Math.min(15000,600*2**Math.min(retry++,5))*(.75+Math.random()*.5));};

 }
 let sending=false,hostActing=false;
 async function sendAnswer(packet){
   if(sending)return;
   model.pendingAnswer=packet.answer;
   sending=true;model.busy=true;model.submitting=true;draw();
   try{
     const result=await api('submit',packet,'POST',40000);
     sessionPut('sr-selection:'+room+':'+packet.round_id,String(packet.answer));
     const selection='sr-answer:'+room+':'+packet.round_id;
     sessionPut(selection,null);
     if(model.state?.round_id!==packet.round_id)return;
     model.state.me.submission=result.result;
     tone(660,.12);
     announce(result.result==='INCORRECT'?'Answer recorded. The round continues for other players.':'Answer recorded. Watch for the presenter’s reveal.');
   }
   catch(e){if(e.status&&e.status<500){sessionPut('sr-answer:'+room+':'+packet.round_id,null);announce(label(e));}else{announce('Confirmation pending. Reconnecting with the same answer.');clearTimeout(timer);timer=setTimeout(connect,900+Math.random()*400);}try{await sync();}catch{}}
   finally{sending=false;model.busy=false;model.submitting=!!pending()&&model.state?.status==="QUESTION_OPEN";draw();}
 }
 function dialog(title,detail,yes){
   return new Promise(resolve=>{modalOpen=true;const d=document.createElement('dialog'),h=document.createElement('h2'),p=document.createElement('p'),ok=document.createElement('button'),cancel=document.createElement('button');
     h.textContent=title;p.textContent=detail;ok.textContent=yes;ok.className='btn danger';cancel.textContent='Keep playing';cancel.className='btn secondary';
     const box=document.createElement('div');box.className='actions';box.append(cancel,ok);d.append(h,p,box);document.body.append(d);d.showModal();cancel.focus();
     const end=v=>{d.close();d.remove();modalOpen=false;draw();resolve(v);};ok.onclick=()=>end(true);cancel.onclick=()=>end(false);d.oncancel=e=>{e.preventDefault();end(false);};
   });
 }
 document.addEventListener('input',ev=>{
   const name=ev.target.name;
   if(name==='reading_seconds'||name==='answer_seconds')model[name]=ev.target.value;
 });
 document.addEventListener('change',async ev=>{
   if(ev.target.name==='allow_repeat'){model.allowRepeat=ev.target.checked;return;}
   if(role!=='host'||ev.target.name!=='workbook')return;
   const file=ev.target.files[0];if(!file)return;
   const selection={name:file.name,reading:true};model.quizImport=selection;draw();
   try{selection.questions=await readQuizWorkbook(file);}
   catch(e){selection.error=e.message;}
   finally{selection.reading=false;if(model.quizImport===selection)draw();}
 });
 document.addEventListener('submit',async ev=>{
   const f=ev.target,act=f.dataset.act;if(!['join','create','import'].includes(act))return;
   ev.preventDefault();if(f.dataset.pending)return;f.dataset.pending='1';const vals=new FormData(f);const submit=f.querySelector('[type="submit"]');if(submit)submit.disabled=true;
   try{
     if(act==='join'){const pin=String(vals.get('pin')||model.pin).trim();if(!vals.has('nickname')){location.assign('/join?pin='+encodeURIComponent(pin));return;}
       const keyName='sr-join:'+pin;
       const joinKey=sessionGet(keyName)||(randomID()+randomID()).replaceAll('-','');
       sessionPut(keyName,joinKey);
       if(submit)submit.textContent='Joining…';
       const d=await api('join',{pin,nickname:String(vals.get('nickname')||''),avatar:Number(vals.get('avatar')||model.avatar||0),join_key:joinKey},'POST',40000);
       sessionPut(keyName,null);location.assign('/play?room='+d.room_id);}
     if(act==='create'||act==='import'){
       const imp=model.quizImport;if(imp&&!imp.questions)return;
       if(act==='create'){const d=await api('rooms',{allow_repeat:vals.has('allow_repeat'),reading_seconds:Number(vals.get('reading_seconds')),answer_seconds:Number(vals.get('answer_seconds')),questions:imp?.questions});location.assign('/presenter?room='+d.room_id);}
       else if(imp&&model.state?.status==='LOBBY'){
         await api('questions',{room_id:room,state_version:model.state.state_version,questions:imp.questions},'PUT');
         model.quizImport=null;await sync();draw();announce(countQuestions(imp.questions.length));
       }
     }
   }catch(e){announce(label(e));}finally{delete f.dataset.pending;if(submit){submit.disabled=false;if(act==='join')submit.textContent='Join room';}}
 });
 function countQuestions(count){return count+' question'+(count===1?'':'s')+' ready in this room.';}
 document.addEventListener('click',async ev=>{
   const b=ev.target.closest('[data-act]');if(!b||b.tagName==='FORM'||b.disabled)return;const act=b.dataset.act;
   if(act==='audio'){try{audioCtx??=new (window.AudioContext||window.webkitAudioContext)();await audioCtx.resume();model.audioEnabled=!model.audioEnabled;tone(440,.11);draw();}catch{announce('Audio is unavailable in this browser.');}return;}
   if(act==='copy'){try{await navigator.clipboard.writeText(model.joinURL);announce('Join link copied.');}catch{announce(model.joinURL);}return;}
   if(act==='clear-workbook'){model.quizImport=null;draw();return;}
   if(act==='answer'){const s=model.state;if(s?.status==='QUESTION_OPEN'&&!pending()&&!s.me?.submission&&serverTime()<=s.deadline_at){const p={room_id:room,round_id:s.round_id,answer:Number(b.dataset.index),idempotency_key:randomID()};sessionPut(pendingKey(),JSON.stringify(p));await sendAnswer(p);}return;}
   if(act==='avatar'&&role==='player'&&room){try{await api('avatar',{room_id:room,avatar:Number(b.dataset.index)});await sync();}catch(e){announce(label(e));}return;}
   if(role!=='host'||!room||model.busy||!model.state)return;
   const state=model.state;
   if(act==='end'&&!(await dialog('End this room?','All players will see the final standings. Answers already received will count. This room cannot resume.','End room')))return;
   if(act==='void'&&!(await dialog('Void this round?','Its winner and submissions will be removed from the official results. You can rerun the same question.','Void round')))return;
   if(act==='skip'&&!(await dialog('Finish this void round?','It will appear as void in the final results.','Confirm')))return;
   if(act==='kick'&&!(await dialog('Remove this participant?','This nickname and session will lose access to the room.','Remove participant')))return;
   hostActing=true;model.busy=true;draw();
   try{
     if(act==='kick'){await api('kick',{room_id:room,participant_id:b.dataset.id});await sync();}
     else if(['start','pause','resume','reveal','explain','next','void','rerun','skip','end'].includes(act))accept(await api('action?state=1',{room_id:room,round_id:state.round_id,state_version:state.state_version,action:act}));
     else return;
     announce('');
   }catch(e){announce(label(e));try{await sync();}catch{}}finally{hostActing=false;model.busy=false;draw();}
 });
 async function boot(){
  if(room){
    if(role==='projector'){model.projectorToken=location.hash.slice(1)||sessionGet('sr-projector:'+room)||'';if(location.hash){sessionPut('sr-projector:'+room,model.projectorToken);history.replaceState(null,'',location.pathname+location.search);}}
    draw();await connect();
  }else if(model.page==='presenter'){draw();try{model.rooms=(await api('rooms')).rooms;}catch(e){announce(label(e));}draw();}
  else {
    draw();
    if(model.page==='join'||model.page==='landing'){
      try{
        const check=await fetch('/healthz',{cache:'no-store',signal:AbortSignal.timeout(5000)});
        if(check.status===503)announce(messages.STORAGE_BLOCKED);
      }catch{}
    }
  }
 }
 window.addEventListener('online',()=>{if(room)connect();});window.addEventListener('offline',()=>{if(room)netError();});
 window.addEventListener('pageshow',e=>{if(e.persisted&&room)connect();});
 document.addEventListener('visibilitychange',()=>{if(room&&document.visibilityState==='visible')connect();});
 setInterval(()=>{if(role==='projector'&&model.state?.status==='LOBBY'&&model.state.participants.length>18)draw();},7000);
 setInterval(tick,125);boot().catch(e=>announce(label(e)));
})();
