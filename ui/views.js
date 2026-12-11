/* Presentation only. Server snapshots control which round information is available. */
(function () {
  'use strict';
  const symbols = ['▲', '◆', '●', '■'];
  const shapes = ['Circle', 'Diamond', 'Triangle', 'Square', 'Ring', 'Cross'];
  const avatars = ['●', '◆', '▲', '■', '◎', '✚'];
  const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[ch]);
  const num = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const two = value => String(num(value)).padStart(2, '0');
  const disabled = flag => flag ? ' disabled' : '';
  const avatar = index => avatars[index] || avatars[0];
  const indexLabel = index => String.fromCharCode(65 + index);
  const action = (act, label, kind, block = false) =>
    '<button type="button" class="btn '+kind+'" data-act="'+act+'"'+disabled(block)+'>'+escape(label)+'</button>';
  function localURL(value, fallback = '/') {
    if (!value) return fallback;
    try {
      const base = window.location.origin;
      const u = new URL(value, base);
      return u.origin === base && /^https?:$/.test(u.protocol) ? escape(u.href) : fallback;
    } catch { return fallback; }
  }
  function qrSource(url) {
    if (typeof url === 'string' && /^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(url)) return url;
    return localURL(url, '');
  }
  function countLabel(n, word) { return num(n)+' '+word+(num(n)===1?'':'s'); }
  function groupedPin(value) {
    const pin = String(value || '');
    return /^\d{6}$/.test(pin)
      ? '<span>'+pin.slice(0,3)+'</span><span>'+pin.slice(3)+'</span>'
      : escape(pin);
  }

  function top(m, role) {
    const presenter = m.page === 'presenter' || (m.page === 'room' && role === 'host');
    const brand = '<div class="brand-lock"><a class="brand" href="/" aria-label="Studio Rush home">studio.rush</a>'+
      (presenter?'<span class="brand-context"><span aria-hidden="true">/</span> Presenter</span>':'')+'</div>';
    let right = '';
    if (m.page === 'room') {
      const s = m.state;
      let status = 'Connecting';
      if (s) status = presenter?'Live':s.status==='LOBBY'?'Lobby open':s.status==='FINAL_RESULTS'?'Final results':'Round '+two(s.round_number)+' / 07';
      if (m.connected === false) status = 'Reconnecting';
      right = '<span class="pill'+(!s || m.connected===false?' offline':'')+'"><i aria-hidden="true"></i>'+status+'</span>';
    } else if (!presenter) {
      right = '<a class="header-link" href="/presenter">Presenter access <span aria-hidden="true">↗</span></a>';
    }
    return '<header class="mast"><div class="frame mast-inner">'+brand+right+'</div></header>';
  }

  function pinForm(label, landingPage, pin) {
    return '<form class="pin-form stack" action="/join" method="get"><label class="field">'+
      'Game PIN<input name="pin" type="text" inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6" required autocomplete="off" placeholder="000 000" value="'+escape(pin || '')+'"></label>'+
      '<button class="primary" type="submit">'+label+(landingPage?'<span class="button-arrow" aria-hidden="true">→</span>':'')+'</button></form>';
  }

  function landing() {
    return '<section class="hero"><div class="hero-main"><p class="eyebrow">The live quiz experience</p>'+
      '<h1 class="hero-title"><span class="sr-only">Studio Rush. </span>Think fast.<br><span>Play smart.</span></h1>'+
      '<p class="tagline">Good questions. Great competition.</p>'+pinForm('Join game',true)+'</div></section>';
  }
  function rules(repeat) {
    const repeatRule = repeat === undefined ? 'The presenter sets whether previous winners can win again.'
      : repeat ? 'Repeat winners are allowed in this room.' : 'Each player can win a prize once in this room.';
    return '<aside class="rules"><h2>How to play</h2><ol><li>Choose one answer in each 30-second round.</li>'+
      '<li>The server awards the round to the first correct answer it accepts. Network latency affects acceptance order.</li>'+
      '<li>Organisers distribute prizes manually. '+repeatRule+'</li></ol></aside>';
  }
  function picker(current, inLobby) {
    const label = inLobby?'Change avatar':'Choose an avatar';
    return '<fieldset class="picker"><legend>'+label+'</legend><div class="avatar-options">'+avatars.map((symbol, i) => inLobby
      ? '<button type="button" class="avatar" data-act="avatar" data-index="'+i+'" aria-label="'+shapes[i]+'" aria-pressed="'+(i===num(current))+'">'+symbol+'</button>'
      : '<label class="avatar-choice"><input type="radio" name="avatar" value="'+i+'" '+(i===num(current)?'checked':'')+'><span aria-hidden="true">'+symbol+'</span><span class="sr-only">'+shapes[i]+'</span></label>').join('')+'</div></fieldset>';
  }
  function joinForm(m) {
    const pin = String(m.pin||'');
    const ready = /^\d{6}$/.test(pin);
    const form = ready
      ? '<p class="eyebrow">Room '+escape(pin)+'</p><h1 class="title">Pick a nickname.</h1><p class="lead">This is the name everyone will see if you win.</p>'+
        '<form class="stack" data-act="join"><input type="hidden" name="pin" value="'+escape(pin)+'">'+
        '<label class="field">Nickname<input name="nickname" required maxlength="22" autocomplete="off" placeholder="Your nickname" value="'+escape(m.nickname)+'"></label>'+
        picker(m.avatar,false)+'<div class="actions"><button class="primary" type="submit"'+disabled(m.busy)+'>Join room</button><a href="/join" class="text-link">Change PIN</a></div></form>'
      : '<p class="eyebrow">Player entrance</p><h1 class="title">Join a game.</h1><p class="lead">Enter the six-digit PIN on the projector.</p>'+
        pinForm('Continue',false,pin);
    return '<section class="stage entrance"><div class="form-panel">'+form+'</div>'+rules(undefined)+'</section>';
  }
  function hostEntry(m) {
    if(m.loadingAuth)return '<section class="stage"><p class="eyebrow">Organiser access</p><h1 class="title">Opening presenter desk…</h1></section>';
    if (!m.hostAuthenticated) {
      return '<section class="stage entrance host-entry"><div class="form-panel"><p class="eyebrow">Organiser access</p><h1 class="title">Presenter desk.</h1>'+
        (m.signedIn?'<p class="lead">This account does not have presenter access. Sign in with your authorised organiser email.</p><div class="actions"><a class="btn primary" href="/signout-with-chatgpt?return_to=%2Fpresenter" target="_top">Switch account</a></div>':
        '<p class="lead">Sign in with the verified email for your organiser account.</p><div class="actions"><a class="btn primary" href="/signin-with-chatgpt?return_to=%2Fpresenter" target="_top">Sign in with ChatGPT</a></div>')+'</div></section>';
    }
    const rooms = Array.isArray(m.rooms) ? m.rooms : [];
    const recent = rooms.length ? '<aside class="rules"><h2>Quiz rooms</h2><ul class="room-list">'+rooms.map(r=>'<li><a href="'+
      localURL(r.url||('/presenter?room='+encodeURIComponent(r.room_id||r.id)))+'">Room '+escape(r.pin)+'</a></li>').join('')+'</ul></aside>' : '';
    return '<section class="stage entrance desk-entry"><div class="form-panel"><p class="eyebrow">Presenter desk</p><h1 class="title">Create a room.</h1>'+
      '<p class="lead">Set the winner policy, then share the room PIN.</p><form class="stack" data-act="create">'+
      '<label class="switch-label"><input type="checkbox" name="allow_repeat" checked>Allow repeat winners</label>'+
      '<p class="help">When enabled, a student can win more than one round.</p><div><button type="submit" class="primary"'+disabled(m.busy)+'>Create room</button></div></form><p class="help">Signed in as '+escape(m.email)+' · <a href="/signout-with-chatgpt?return_to=%2Fpresenter" target="_top">Sign out</a></p></div>'+recent+'</section>';
  }
  function qrImage(m) {
    const src = qrSource(m.qrURL);
    return src?'<img id="qr" class="qr" src="'+src+'" alt="Scan to join this room" width="200" height="200">':'';
  }

  function pinBlock(m,s) {
    const pin = String(s.pin || m.pin || '');
    return '<div class="pin-block"><h1 class="eyebrow">Join the game</h1><p class="pin" aria-label="Room PIN '+escape(pin.split('').join(' '))+'">'+groupedPin(pin)+'</p>'+
      '<p class="lead">Enter this PIN on your device.</p></div>';
  }

  function joinLink(m,s) {
    const path='/join?pin='+encodeURIComponent(s.pin);
    return '<a class="join-address" href="'+localURL(m.joinURL || path)+'">'+escape(m.joinURL || path)+'</a>';
  }

  function roster(s,role) {
    const host = role==='host';
    const count = num(s.participant_count);
    const people = Array.isArray(s.participants)?s.participants:[];
    const visible = host?people:people.slice(0,18);
    const chips = visible.map(p=>{
      const name = escape(p.name || p.nickname || p.display_name);
      const remove = host?'<button type="button" class="remove" data-act="kick" data-id="'+escape(p.participant_id || p.id)+'" aria-label="Remove '+name+'">×</button>':'';
      return '<span class="chip"><b aria-hidden="true">'+avatar(p.avatar)+'</b>'+name+remove+'</span>';
    }).join('');
    const extra = !host && count>visible.length && visible.length?'<span class="chip remainder">+'+(count-visible.length)+'</span>':'';
    return '<section class="roll"><div class="roll-heading"><h2><strong>'+count+'</strong> '+(count===1?'player joined':'players joined')+'</h2>'+
      (!host && role!=='player'?'<span class="small">'+num(s.connected_count)+' connected</span>':'')+'</div>'+
      (chips?'<div class="players"'+(host?' tabindex="0" role="region" aria-label="Participants to moderate"':'')+'>'+chips+extra+'</div>':'')+
      '<p class="small waiting">Waiting for the presenter to begin…</p></section>';
  }

  function soundButton(m) {
    return action('audio',m.audioEnabled?'Mute audio':'Enable audio','secondary');
  }

  function lobby(m,s) {
    if(m.role==='host') {
      return '<div class="panel-intro"><p class="eyebrow">Waiting lobby</p><h2>Waiting to start.</h2><p class="lead">Share the PIN or the QR code to bring players into the room.</p></div>'+
        roster(s,'host')+'<p class="small room-policy">'+(s.allow_repeat?'Repeat winners allowed.':'One winning round per player.')+'</p>';
    }
    if(m.role==='player') {
      const me=s.me || {};
      return '<div class="joined-intro"><p class="eyebrow">Waiting lobby</p><h1 class="title">You’re in!</h1>'+
        '<p class="lead"><strong>'+escape(me.nickname || me.name || m.nickname)+'</strong>, keep this screen open.</p>'+
        '<p class="your-pin"><span>Room PIN</span><strong class="pin-inline">'+groupedPin(s.pin)+'</strong></p></div>'+
        '<div class="player-waiting">'+roster(s,'player')+picker(me.avatar ?? m.avatar,true)+'</div>'+rules(Boolean(s.allow_repeat));
    }
    return '<div class="projector-join"><div class="pin-and-code">'+pinBlock(m,s)+qrImage(m)+'</div>'+joinLink(m,s)+'</div>'+
      roster(s,'projector')+'<p class="small room-policy">First server-accepted correct answer wins. '+(s.allow_repeat?'Repeat winners allowed.':'One winning round per player.')+'</p>';
  }

  function timeStrip(s,host) {
    const seconds = Math.max(0,Math.ceil((num(s.deadline_at)-num(s.server_now))/1000));
    return '<div class="clock-strip"><div class="question-head"><span class="'+(host?'small':'eyebrow')+'">'+(host?'Time remaining':'Choose your answer')+'</span>'+
      '<strong class="timer" id="timer">'+two(Math.floor(seconds/60))+':'+two(seconds%60)+'</strong></div>'+
      '<div class="progress" aria-hidden="true"><i id="timebar"></i></div></div>';
  }

  function openRound(m,s) {
    const q=s.question || {}, me=s.me || {};
    const player=m.role==='player',host=m.role==='host';
    const submitted=Boolean(me.submission);
    const ineligible=me.eligible===false || (!s.allow_repeat && num(me.wins)>0);
    const waiting=m.busy || m.submitting;
    const choice=submitted ? (me.submission?.answer ?? m.displayAnswer)
      : (m.submitting ? m.pendingAnswer : undefined);
    const blocked=waiting || submitted || ineligible || m.connected===false;
    const options=Array.isArray(q.options)?q.options:[];
    const tiles=options.map((option,i)=>{
      const selected=player && choice===i;
      const mark=selected?(me.submission==='INCORRECT'?'Incorrect':submitted?'Recorded':'Selected'):'';
      const attrs='class="tile'+(selected?' selected':'')+'" data-i="'+i+'"';
      const content='<span class="tile-top" aria-hidden="true"><span class="symbol">'+symbols[i]+'</span><span class="letter">'+indexLabel(i)+'</span>'+
        (mark?'<span class="choice-mark">'+mark+'</span>':'')+'</span><span class="choice-text">'+escape(option)+'</span>';
      return player?'<button type="button" '+attrs+' data-act="answer" id="choice-'+i+'" data-index="'+i+'" aria-label="'+escape(indexLabel(i)+'. '+option+(mark?' · '+mark:''))+'"'+disabled(blocked)+'>'+content+'</button>':
        '<div '+attrs+'>'+content+'</div>';
    }).join('');
    let feedback='';
    if(player) {
      if(submitted) feedback=me.submission==='INCORRECT'?'That answer was incorrect. You can try again next round.':'Your answer is recorded.';
      else if(ineligible) feedback='You already won a round. You can follow the questions here.';
      else if(waiting) feedback='Waiting for server confirmation…';
    }
    const title='<h'+(host?'2':'1')+' class="question-title">'+escape(q.prompt)+'</h'+(host?'2':'1')+'>';
    const answers='<div class="answers">'+tiles+'</div>';
    if(host) return '<p class="eyebrow">Round '+two(s.round_number)+' of 07</p>'+title+answers+timeStrip(s,true);
    return timeStrip(s,false)+title+answers+(player?'<p class="feedback" role="status">'+escape(feedback)+'</p>':'');
  }

  function reveal(s,heading) {
    const w=s.winner;
    if(!w) return message('Round '+two(s.round_number)+' / Result','No winner.','The timer expired before the server accepted a correct answer.',heading);
    const name=w.display_name || w.name || w.winner_display_name;
    return '<section class="winner"><div class="confetti" aria-hidden="true">'+Array(8).fill('<i></i>').join('')+'</div>'+
      '<div class="winner-badge" aria-hidden="true"><i></i><i></i><i></i><i></i></div><p class="eyebrow">First correct answer</p>'+
      '<'+heading+' class="winner-name">'+escape(name)+'</'+heading+'><p class="winner-sub">Round winner</p>'+
      '<div class="result-time"><strong>'+(num(w.response_time_ms)/1000).toFixed(3)+'s</strong><span>Recorded response time</span></div>'+
      '<p class="small reward">Prize pending organiser distribution.</p></section>';
  }

  function explanation(s,heading) {
    const q=s.question || {}, idx=q.correct ?? q.correct_index ?? s.correct;
    const answer=Number.isInteger(idx)?q.options?.[idx]:'';
    return '<div class="answer-review"><p class="eyebrow">Correct answer</p><div class="review-token" data-i="'+(Number.isInteger(idx)?idx:'')+'">'+
      (Number.isInteger(idx)?'<span aria-hidden="true">'+symbols[idx]+'</span> '+indexLabel(idx):'')+'</div>'+
      '<'+heading+'>'+escape(answer)+'</'+heading+'><p class="lead">'+escape(q.explanation ?? s.explanation)+'</p></div>';
  }

  function finalResults(m,s) {
    const list=Array.isArray(s.results)?s.results:[];
    const rows=list.map((r,i)=>{
      const winner=r.winner || r;
      const name=winner.name || winner.display_name || r.winner_display_name;
      const ms=winner.response_time_ms ?? r.response_duration_ms;
      const delivered=r.distributed===true || r.distributed===1 || r.prize_distribution_status==='distributed';
      return '<article><span class="result-round" aria-label="Round '+num(r.round_number ?? i+1)+'">'+two(r.round_number ?? i+1)+'</span>'+
        '<div class="result-name"><p class="label">'+escape(r.topic || 'Round '+(i+1))+'</p><h3>'+escape(name || (r.outcome==='VOID'?'Round voided':'No winner'))+'</h3></div>'+
        (name?'<div class="result-detail"><strong>'+(ms==null?'':(num(ms)/1000).toFixed(3)+'s')+'</strong><span>'+(delivered?'Distributed':'Pending distribution')+'</span></div>':'')+
        (m.role==='host' && name?'<button type="button" class="btn secondary" data-act="distribute" data-round="'+num(r.round_number ?? i+1)+'" data-distributed="'+(!delivered)+'"'+disabled(m.busy)+'>'+(delivered?'Mark pending':'Mark distributed')+'</button>':'')+'</article>';
    }).join('');
    const csv=m.role==='host' && m.csvURL?'<a class="btn primary" href="'+localURL(m.csvURL)+'" download>Export CSV</a>':'';
    return '<div class="results-heading"><div><p class="eyebrow">Seven rounds complete</p><h1 class="title">Final results.</h1></div>'+csv+'</div>'+
      '<div class="results">'+rows+'</div><p class="small">Organisers handle prize distribution.</p>';
  }
  function hostControls(m,s) {
    const options={PAUSED:['resume','Resume round'],LOBBY:['start','Start round 1'],QUESTION_LOCKED:['reveal','Reveal winner'],WINNER_REVEAL:['explain','Show explanation'],
      ANSWER_EXPLANATION:['next',s.round_number===7?'End game and show results':'Continue'],NEXT_ROUND:['start','Start next round'],VOID:['rerun','Re-run this round']};
    const next=options[s.status], mayVoid=['COUNTDOWN','QUESTION_OPEN','QUESTION_LOCKED','WINNER_REVEAL','ANSWER_EXPLANATION'].includes(s.status);
    let buttons=next?action(next[0],next[1],'primary',m.busy):'';
    if(['COUNTDOWN','QUESTION_OPEN'].includes(s.status)) buttons+=action('pause','Pause round','secondary',m.busy);
    if(mayVoid) buttons+=action('void','Void round','danger',m.busy);
    if(s.status==='VOID') buttons+=action('skip',s.round_number===7?'End game':'Skip voided round','secondary',m.busy);
    return buttons?'<nav class="host-controls" aria-label="Presenter controls">'+buttons+'</nav>':'';
  }
  function message(label,title,description,heading='h1') {
    return '<div class="result-band"><p class="eyebrow">'+escape(label)+'</p><'+heading+' class="title">'+escape(title)+'</'+heading+'><p class="lead">'+escape(description)+'</p></div>';
  }

  function telemetry(m,s) {
    const url=localURL(m.projectorURL,'');
    const lobbyOpen=s.status==='LOBBY';
    return '<aside class="telemetry panel" aria-label="Room information"><p class="eyebrow">Room PIN</p><p class="pin">'+groupedPin(s.pin)+'</p>'+
      (lobbyOpen?'<div class="host-join">'+qrImage(m)+'<div>'+joinLink(m,s)+action('copy','Copy join URL','text-button')+'</div></div>':'')+
      '<dl class="metrics"><div><dt>Connected players</dt><dd><strong>'+num(s.connected_count)+'</strong><span class="sr-only"> connected</span></dd></div>'+
      '<div><dt>Answers received</dt><dd><strong>'+num(s.submission_count)+'</strong><span class="total"> / '+num(s.participant_count)+'</span></dd></div></dl>'+
      (url?'<a class="btn secondary projector-link" href="'+url+'" target="_blank" rel="noopener">Open projector <span aria-hidden="true">↗</span></a>':'')+'</aside>';
  }

  function room(m) {
    const s=m.state;
    if (!s) return '<section class="stage status-stage">'+message('Studio Rush','Connecting to the room…','')+'</section>';
    const round='Round '+two(s.round_number)+' / 07';
    const heading = m.role==='host'?'h2':'h1';
    let body;
    switch(s.status) {
      case 'LOBBY': body=lobby(m,s);break;
      case 'PAUSED': body=message(round,'Round paused.','The clock is stopped. Your answers are saved.',heading);break;
      case 'COUNTDOWN': body='<div class="countdown-stage"><p class="eyebrow">'+round+'</p><'+heading+'>Ready to play?</'+heading+'><strong id="timer" class="countdown">'+Math.max(0,Math.ceil((num(s.opened_at)-num(s.server_now))/1000))+'</strong></div>';break;
      case 'QUESTION_OPEN': body=openRound(m,s);break;
      case 'QUESTION_LOCKED': body=message(round,'Round locked.','Answers are in. The presenter will reveal the winner.',heading);break;
      case 'WINNER_REVEAL': body=reveal(s,heading);break;
      case 'ANSWER_EXPLANATION': body=explanation(s,heading);break;
      case 'NEXT_ROUND': body=message('Next round','Get ready.','The presenter will start the next countdown.',heading);break;
      case 'VOID': body=message(round,'Round voided.','The presenter can rerun this round. Its previous result is excluded.',heading);break;
      case 'FINAL_RESULTS': body=finalResults(m,s);break;
      default: body=message('Studio Rush','Updating room state…','',heading);
    }
    if(m.role==='host' && s.status!=='FINAL_RESULTS') {
      body='<div class="dashboard-heading"><p class="eyebrow">Current room</p><h1>Game control</h1></div>'+
        '<div class="control-grid"><div class="active-panel panel">'+body+hostControls(m,s)+'</div>'+telemetry(m,s)+'</div>';
    } else if(m.role!=='host') {
      body+='<div class="audio-control">'+soundButton(m)+'</div>';
    }
    return '<section class="stage phase-'+escape(s.status.toLowerCase())+'">'+body+'</section>';
  }

  const footerLabels={
    LOBBY:'Lobby open',COUNTDOWN:'Starting soon',QUESTION_OPEN:'Round in progress',QUESTION_LOCKED:'Round locked',PAUSED:'Round paused',
    WINNER_REVEAL:'Winner reveal',ANSWER_EXPLANATION:'Answer review',NEXT_ROUND:'Between rounds',VOID:'Round voided',FINAL_RESULTS:'Final results'
  };
  function footer(m) {
    const s=m.state;
    const left=m.page==='room' && s?.status==='QUESTION_OPEN' && m.role!=='host'
      ? num(s.submission_count)+' of '+num(s.participant_count)+' answers received'
      : 'OpenAI Student Collective at KIIT';
    const right=m.page==='room' && s?footerLabels[s.status]:m.page==='landing'?'Ready when you are.':'Studio Rush';
    return '<footer class="foot"><div class="frame foot-inner"><span>'+left+'</span><span>'+escape(right)+'</span></div></footer>';
  }

  window.renderView = function renderView(model) {
    const m=model || {}, role=m.role || 'player';
    const human={host:'presenter',projector:'projector',player:'mobile'}[role] || 'mobile';
    let body;
    switch(m.page) {
      case 'room': body=room(m);break;
      case 'join': body=joinForm(m);break;
      case 'presenter': body=hostEntry(m);break;
      case 'error': body='<section class="stage status-stage">'+message('Room access','Unable to open this room.',m.errorMessage)+'<a class="btn secondary" href="/join">Join a game</a></section>';break;
      default: body=landing();
    }
    const notice=m.notice || (m.page==='room' && m.connected===false?'Connection interrupted. Reconnecting to the room…':'');
    return '<div class="shell '+human+' page-'+escape(m.page || 'landing')+'">'+top(m,role)+'<main id="main" class="frame">'+
      (notice?'<div class="banner" role="status">'+escape(notice)+'</div>':'')+body+'</main>'+footer(m)+'</div>';
  };
}());
