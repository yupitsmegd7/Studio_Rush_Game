const BASE={'x-content-type-options':'nosniff','referrer-policy':'no-referrer','cache-control':'no-store','permissions-policy':'camera=(), microphone=(), geolocation=()','strict-transport-security':'max-age=31536000'};
function json(v,code=200,h={}){return new Response(JSON.stringify(v),{status:code,headers:{...BASE,'content-type':'application/json;charset=utf-8',...h}});}
const CSP="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";
function shell(presenter){
 const importer=presenter?'<script defer src="/read-excel-file.js"></script><script defer src="/quiz-import.js"></script>':'';
 return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#101112"><meta name="robots" content="noindex"><meta name="description" content="Live quiz rooms for the OpenAI Student Collective at KIIT."><title>studio.rush · Live quiz</title><link rel="icon" href="/brand.png?v=studio"><link rel="stylesheet" href="/styles.css">'+importer+'<script defer src="/views.js"></script><script defer src="/app.js"></script></head><body><div id="app" aria-live="off"></div><div id="notice" role="status" aria-live="polite"></div><noscript>Enable JavaScript to join Studio Rush.</noscript></body></html>',{headers:{...BASE,'content-type':'text/html;charset=utf-8','content-security-policy':CSP}});
}
function qrSVG(text){
  const QR=qrModule('index'),code=new QR(0,0);code.addData(text);code.make();
  const count=code.getModuleCount();let path='';
  for(let y=0;y<count;y++)for(let x=0;x<count;x++)if(code.isDark(y,x))path+='M'+(x+4)+' '+(y+4)+'h1v1h-1z';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+(count+8)+' '+(count+8)+'" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="black" d="'+path+'"/></svg>';
}
const bursts=new Map();
function submissionBudget(req,room){
 const session=cookie(req,'sr_p_'+room);
 if(!session)return;
 const key=room+session,now=Date.now();
 if(bursts.size>2000)for(const [k,v] of bursts){if(v.until<=now)bursts.delete(k);}
 const budget=bursts.get(key);
 if(!budget||budget.until<=now){bursts.set(key,{count:1,until:now+10000});return;}
 if(++budget.count>160)fail(429,'SLOW_DOWN');
}
let nextClean=0;
async function route(req,env,ctx) {
 const url=new URL(req.url),path=url.pathname,method=req.method;
 if(url.protocol==='http:'&&url.origin!==env.localJoinOrigin&&!['localhost','127.0.0.1'].includes(url.hostname))return Response.redirect('https://'+url.host+url.pathname+url.search,308);
 if(env.DB&&path==='/'&&Date.now()>nextClean){nextClean=Date.now()+3600000;ctx.waitUntil(clean(env.DB).catch(()=>{nextClean=0;}));}
 if(method==='GET'){
  if(['/','/presenter','/projector','/join','/play'].includes(path))return shell(path==='/presenter');
  if(path==='/brand.png')return new Response(Uint8Array.from(atob(BRAND),x=>x.charCodeAt(0)),{headers:{...BASE,'content-type':'image/png','cache-control':'public,max-age=86400'}});
  if(Object.hasOwn(ASSETS,path))return new Response(ASSETS[path],{headers:{...BASE,'content-type':path.endsWith('.css')?'text/css;charset=utf-8':'application/javascript;charset=utf-8'}});
  if(path==='/studio-rush-template.xlsx')return new Response(Uint8Array.from(atob(QUIZ_TEMPLATE),ch=>ch.charCodeAt(0)),{headers:{...BASE,'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-disposition':'attachment; filename="studio-rush-template.xlsx"'}});
  if(path==='/qr.svg'){
   const pin=url.searchParams.get('pin');if(!/^\d{6}$/.test(pin||''))fail(400,'INVALID_PIN');
   return new Response(qrSVG((env.localJoinOrigin||url.origin)+'/join?pin='+pin),{headers:{...BASE,'content-type':'image/svg+xml','content-security-policy':"default-src 'none'"}});
  }
 }
 if(!path.startsWith('/api/'))fail(404,'NOT_FOUND');
 const db=env.DB;

 if(path==='/api/join'&&method==='POST')return join(env,await jsonBody(req),req);
 if(path==='/api/submit'&&method==='POST'){const b=await jsonBody(req);submissionBudget(req,b.room_id);return submit(req,env,b,url);}
 if((path==='/api/state'||path==='/api/events')&&method==='GET'){
  const room=checkedID(url.searchParams.get('room_id')),a=await actor(req,env,room,url,false,true);
  if(path.endsWith('events'))return events(req,env,room,a,ctx);
  refreshPresence(db,room,a,ctx);
  const f=a.initialFrame;
  const data=f?{...f.state,me:f.players.get(a.pid)}:a.role==='player'&&env.feed?await eventSnapshot(db,room,a,(await revision(db,room))?.state_version):await snapshot(db,room,a);
  return json(playerView({...data,server_now:Date.now()},a,url));
 }
 if(path==='/api/avatar'&&method==='POST'){
  const b=await jsonBody(req),room=checkedID(b.room_id),a=await actor(req,env,room,url,true);
  if(!Number.isInteger(b.avatar)||b.avatar<0||b.avatar>5)fail(400,'INVALID_AVATAR');
  if(db.call)return json(await db.call('avatar',{room,pid:a.pid,avatar:b.avatar}));
  const r=await bind(db,"UPDATE participants SET avatar=? WHERE id=? AND removed=0 AND EXISTS(SELECT 1 FROM rooms WHERE id=? AND phase='LOBBY')",b.avatar,a.pid,room).run();
  if(!r.meta.changes)fail(409,'LOBBY_CLOSED');return json({ok:true});
 }
 if(path==='/api/rooms'&&method==='GET'){
  return json({rooms:await hostedRooms(req,db)});
 }
 if(path==='/api/export'&&method==='GET'){
  const room=checkedID(url.searchParams.get('room_id'));
  await requireHost(req,db,room);
  if(!db.call&&!await bind(db,"SELECT id FROM rooms WHERE id=? AND phase='FINAL_RESULTS' AND expires_at>"+NOW,room).first())fail(409,'FINAL_RESULTS_REQUIRED');
  return new Response(exportCSV(await results(db,room)),{headers:{...BASE,'content-type':'text/csv;charset=utf-8','content-disposition':'attachment; filename="studio-rush-winners.csv"'}});
 }
 const imports=(path==='/api/rooms'&&method==='POST')||(path==='/api/questions'&&method==='PUT');
 const b=await jsonBody(req,imports?2*1024*1024:4096);
 if(path==='/api/rooms'&&method==='POST')return newRoom(env,b);
 const room=checkedID(b.room_id);
 await requireHost(req,db,room);
 if(path==='/api/questions'&&method==='PUT')return replaceQuestions(db,b);
 if(path==='/api/action'&&method==='POST'){
  const response=await action(env,b);
  if(url.searchParams.get('state')==='1')return json(await snapshot(db,room,{role:'host'}));
  return response;
 }
 if(path==='/api/rooms'&&method==='DELETE'){
  if(typeof b.confirm!=='string'||!/^\d{6}$/.test(b.confirm))fail(400,'CONFIRM_PIN');
  if(db.call)return json(await db.call('delete',{room,pin:b.confirm}));
  const r=await bind(db,'DELETE FROM rooms WHERE id=? AND pin=?',room,b.confirm).run();if(!r.meta.changes)fail(409,'CONFIRM_PIN');return json({ok:true});
 }
 if(path==='/api/kick'&&method==='POST'){
  if(db.call)return json(await db.call('kick',{room,pid:checkedID(b.participant_id)}));
  const r=await bind(db,"UPDATE participants SET removed=1 WHERE id=? AND room_id=? AND EXISTS(SELECT 1 FROM rooms WHERE id=? AND phase='LOBBY' AND expires_at>"+NOW+")",checkedID(b.participant_id),room,room).run();
  if(!r.meta.changes)fail(409,'LOBBY_CLOSED');return json({ok:true});
 }
 if(path==='/api/distribute'&&method==='POST'){
  if(typeof b.distributed!=='boolean'||!Number.isInteger(b.round_number)||b.round_number<1||b.round_number>MAX_QUIZ_QUESTIONS)fail(400,'INVALID_DISTRIBUTION');
  if(db.call)return json(await db.call('distribute',{room,number:b.round_number,distributed:b.distributed}));
  const guard="EXISTS(SELECT 1 FROM rooms WHERE id=? AND phase='FINAL_RESULTS' AND expires_at>"+NOW+")";
  const [r]=await db.batch([bind(db,'UPDATE rounds SET distributed=? WHERE room_id=? AND number=? AND winner_id IS NOT NULL AND '+guard,+b.distributed,room,b.round_number,room),
    bind(db,"UPDATE rooms SET revision=revision+1 WHERE id=? AND phase='FINAL_RESULTS' AND changes()>0",room)]);
  if(!r.meta.changes)fail(409,'NO_DISTRIBUTABLE_WIN');return json({ok:true});
 }
 fail(404,'NOT_FOUND');
}
export default {
 roomFrame(db,room){return snapshot(db,room,{role:'stream-players'});},
 async fetch(req,env,ctx){
   const begin=performance.now();let response;
   try{response=await route(req,env,ctx);}catch(e){if(!e.status)console.error('Studio Rush request failed',e.message);response=json({error:e.code==='BLOCKED'?'STORAGE_BLOCKED':e.status?e.code:'SERVICE_UNAVAILABLE',detail:e.code==='INVALID_QUESTIONS'?e.message:undefined},e.status||503,dbTiming({duration:e.dbMs}));}
   if(new URL(req.url).pathname.startsWith('/api/'))response.headers.append('server-timing','app;dur='+(performance.now()-begin).toFixed(2));
   return response;
 },
 async scheduled(_event,env,ctx){ctx.waitUntil(clean(env.DB));}
};
