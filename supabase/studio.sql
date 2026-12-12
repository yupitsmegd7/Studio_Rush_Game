-- Install once in a fresh, isolated schema. No application tables are exposed to PostgREST.
create schema studio_rush;
revoke all on schema studio_rush from public,anon,authenticated;
set local search_path = studio_rush,pg_catalog;
create table credential (singleton boolean primary key default true check (singleton), digest bytea not null);
create table rooms (
 id uuid primary key, pin text unique not null check(pin ~ '^[0-9]{6}$'),
 host_hash text unique not null, projector_token text not null, allow_repeat boolean not null,
 question_count int not null check(question_count between 1 and 100),
 reading_seconds int not null check(reading_seconds between 0 and 120),
 answer_seconds int not null check(answer_seconds between 1 and 600),
 phase text not null default 'LOBBY', current_number int not null default 0,
 revision bigint not null default 1, created_at timestamptz default now(), expires_at timestamptz default now()+interval '7 days'
);
create index on rooms(expires_at);
create table questions (
 room_id uuid references rooms on delete cascade, number int, question jsonb not null,
 primary key(room_id,number)
);
create table players (
 id uuid primary key, room_id uuid not null references rooms on delete cascade,
 token_hash text not null, name text not null, avatar int not null check(avatar between 0 and 5),
 last_seen bigint not null, removed boolean not null default false,
 correct int not null default 0, bonus int not null default 0, elapsed bigint not null default 0,
 wins int not null default 0, unique(room_id,token_hash)
);
create unique index on players(room_id,lower(name));
create table rounds (
 room_id uuid references rooms on delete cascade, number int, id uuid not null unique, phase text not null default 'TIMED',
 opened_at bigint not null, deadline_at bigint not null, closed_at bigint, submission_count int not null default 0,
 winner_id uuid, fastest_id uuid, winning_time bigint, winning_duration bigint, distributed boolean not null default false,
 primary key(room_id,number)
);
create table attempts (
 room_id uuid not null references rooms on delete cascade, round_id uuid not null, participant_id uuid not null,
 request_key uuid not null, answer int not null check(answer between 0 and 3),
 result text not null, accepted_at bigint not null, response_time_ms bigint not null,
 primary key(round_id,participant_id),unique(participant_id,request_key)
);
create index on attempts(room_id);
alter table credential enable row level security;
alter table rooms enable row level security;
alter table questions enable row level security;
alter table players enable row level security;
alter table rounds enable row level security;
alter table attempts enable row level security;
revoke all on all tables in schema studio_rush from public,anon,authenticated;

create function millis() returns bigint language sql volatile set search_path='' as
$$select floor(extract(epoch from clock_timestamp())*1000)::bigint$$;

create view live_rooms with (security_invoker=true) as
 with v as (
  select r.*,g.id round_id,g.opened_at,g.deadline_at,g.closed_at,g.winner_id,g.submission_count,
   g.winning_time,g.winning_duration,g.phase as round_phase,studio_rush.millis() server_now
  from studio_rush.rooms r left join studio_rush.rounds g on g.room_id=r.id and g.number=r.current_number
  where r.expires_at>now()
 )
 select v.*,case when phase<>'PLAY' then phase when round_phase<>'TIMED' then round_phase
   when server_now<opened_at then 'COUNTDOWN' when server_now<=deadline_at then 'QUESTION_OPEN' else 'QUESTION_LOCKED' end as status,
   revision*4+case when phase='PLAY' and round_phase='TIMED' and server_now>=opened_at
     then case when server_now>deadline_at then 2 else 1 end else 0 end as state_version from v;

-- One MVCC snapshot for leaderboard, timing and private receipts.
create function frame(rid uuid, audience text, pid uuid) returns jsonb
 language sql stable set search_path=studio_rush,pg_catalog as $$
 with v as materialized (select * from live_rooms where id=rid),
 scores as materialized (
   select p.*,10*p.correct+p.bonus as points,
   rank() over(order by 10*p.correct+p.bonus desc,p.correct desc,p.elapsed) place
   from players p where p.room_id=rid and not p.removed
 ), people as (
   select p.id,jsonb_build_object('participant_id',p.id,'nickname',p.name,'avatar',p.avatar,
     'removed',false,'wins',p.wins,'submission',case when v.round_phase='VOID' then null else a.result end) as card
   from scores p cross join v left join attempts a on a.round_id=v.round_id and a.participant_id=p.id
   where audience='stream-players' or p.id=pid
 )
 select (to_jsonb(v)-'host_hash'-'created_at'-'expires_at') || jsonb_build_object(
   'closed_at',case when v.status='QUESTION_LOCKED' then v.deadline_at else v.closed_at end,
   'participant_count',(select count(*) from scores),
   'connected_count',(select count(*) from scores where last_seen>v.server_now-45000),
   'leaderboard',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'correct',correct,
     'bonus',bonus,'points',points,'response_ms',elapsed,'place',place,'online',last_seen>v.server_now-45000)
     order by place,lower(name),id) from scores),'[]'::jsonb),
   'roster',case when audience in ('host','projector') and v.phase='LOBBY' then
     coalesce((select jsonb_agg(jsonb_build_object('participant_id',id,'name',name,'avatar',avatar) order by last_seen desc,id) from scores),'[]'::jsonb)
     else '[]'::jsonb end,
   'personal',case when audience='stream-players' then coalesce((select jsonb_agg(card) from people),'[]'::jsonb)
     else (select card from people where id=pid) end,
   'winner_name',(select name from scores where id=v.winner_id),
   'custom_id',q.question->>'id','prompt',q.question->>'prompt','topic',q.question->>'topic',
   'options',q.question->'options','correct',q.question->'correct','explanation',q.question->>'explanation')
 from v left join questions q on q.room_id=v.id and q.number=v.current_number
$$;

-- A room lock serializes short batches. Only a committed attempt can get a bonus or prize.
create function participate(rid uuid, op text, items jsonb) returns jsonb
 language plpgsql set search_path=studio_rush,pg_catalog as $$
declare
 v live_rooms%rowtype; p players%rowtype; g rounds%rowtype; prev attempts%rowtype;
 item jsonb; outcomes jsonb:='[]'; outrow jsonb; ts bigint; elapsed_ms bigint;
 changed int:=0; right_answer int; is_right boolean; is_first boolean; prize boolean; outcome text;
begin
 if jsonb_array_length(items)>64 then raise exception 'invalid batch'; end if;
 if op in ('submit','join','touch') then
   perform 1 from rooms where id=rid for update;
 end if;
 select * into v from live_rooms where id=rid;
 if not found then return jsonb_build_object('error','ROOM_NOT_FOUND'); end if;
 if op='submit' then
   select * into g from rounds where id=v.round_id;
   select (question->>'correct')::int into right_answer from questions where room_id=rid and number=v.current_number;
 end if;
 for item in select value from jsonb_array_elements(items) loop
   ts:=millis();
   if op='touch' then
     update players set last_seen=ts where id=(item->>'pid')::uuid and room_id=rid and not removed and last_seen<ts-10000;
     outrow:='{}';
   else
     select * into p from players where room_id=rid and token_hash=(item->>'hash');
     if p.removed then outrow:='{"error":"REMOVED"}';
     elsif op='join' then
       if p.id is not null then outrow:=jsonb_build_object('id',p.id,'prior',true);
       elsif v.phase<>'LOBBY' then outrow:='{"error":"JOIN_CLOSED"}';
       else
         insert into players(id,room_id,token_hash,name,avatar,last_seen)
           values ((item->>'pid')::uuid,rid,item->>'hash',item->>'name',(item->>'avatar')::int,ts)
           on conflict do nothing;
         if found then
           changed:=changed+1;
           outrow:=jsonb_build_object('id',item->>'pid');
         else outrow:='{"error":"NAME_TAKEN"}'; end if;
       end if;
     elsif p.id is null then outrow:='{"error":"ROOM_ACCESS_REQUIRED"}';
     elsif op='actor' then outrow:=jsonb_build_object('id',p.id,'last_seen',p.last_seen);
     elsif op='submit' then
       select * into prev from attempts where participant_id=p.id and request_key=(item->>'key')::uuid;
       if found then
         if prev.round_id::text<>item->>'round' then outrow:='{"error":"KEY_REUSED"}';
         else outrow:=jsonb_build_object('result',prev.result,'accepted_at',prev.accepted_at,
             'response_time_ms',prev.response_time_ms,'round_id',prev.round_id); end if;
       elsif v.phase<>'PLAY' or g.id is null or g.phase<>'TIMED' or g.id::text<>item->>'round'
         or ts<g.opened_at or ts>g.deadline_at then outrow:='{"error":"ROUND_CLOSED"}';
       else
         is_right:=(item->>'answer')::int=right_answer;
         is_first:=is_right and g.fastest_id is null;
         prize:=is_right and g.winner_id is null and (v.allow_repeat or p.wins=0);
         outcome:=case when prize then 'WON' when is_right then 'CORRECT' else 'INCORRECT' end;
         elapsed_ms:=ts-g.opened_at;
         insert into attempts values(rid,g.id,p.id,(item->>'key')::uuid,(item->>'answer')::int,outcome,ts,elapsed_ms)
           on conflict do nothing;
         if not found then outrow:='{"error":"ALREADY_SUBMITTED"}';
         else
           changed:=changed+1;
           if is_first then g.fastest_id:=p.id; end if;
           if prize then g.winner_id:=p.id;g.winning_time:=ts;g.winning_duration:=elapsed_ms; end if;
           if is_right then
             update players set correct=correct+1,bonus=bonus+case when is_first then 2 else 0 end,
               elapsed=elapsed+elapsed_ms,wins=wins+prize::int,last_seen=ts where id=p.id;
           end if;
           outrow:=jsonb_build_object('result',outcome,'accepted_at',ts,'response_time_ms',elapsed_ms,'round_id',g.id);
         end if;
       end if;
     else raise exception 'invalid participant operation';
     end if;
   end if;
   outcomes:=outcomes||jsonb_build_array(outrow);
 end loop;
 if changed>0 then
   if op='submit' then
     update rounds set submission_count=submission_count+changed,fastest_id=g.fastest_id,winner_id=g.winner_id,
       winning_time=g.winning_time,winning_duration=g.winning_duration where id=g.id;
   end if;
   update rooms set revision=revision+changed where id=rid;
 end if;
 return outcomes;
end $$;

create function control(rid uuid, b jsonb) returns jsonb
 language plpgsql set search_path=studio_rush,pg_catalog as $$
declare v live_rooms%rowtype; a text:=b->>'action'; ts bigint; opens bigint; n int;
begin
 perform 1 from rooms where id=rid for update;
 select * into v from live_rooms where id=rid;
 if not found then return '{"error":"ROOM_NOT_FOUND"}'; end if;
 ts:=v.server_now;
 if a='end' and v.status='FINAL_RESULTS' then return '{"ok":true}'; end if;
 if (b->>'round_id') is distinct from v.round_id::text then return '{"error":"STATE_CHANGED"}'; end if;
 if a='end' then
   update rounds set closed_at=coalesce(closed_at,least(deadline_at,ts)) where id=v.round_id;
   update rooms set phase='FINAL_RESULTS' where id=rid;
 elsif b->>'state_version' is null or (b->>'state_version')::bigint>v.state_version
   or (a<>'start' and (b->>'state_version')::bigint<>v.state_version) then
   return '{"error":"STATE_CHANGED"}';
 elsif (a='start' and v.status in ('LOBBY','NEXT_ROUND') and v.current_number<v.question_count)
   or (a='rerun' and v.status='VOID') then
   n:=v.current_number+case when a='start' then 1 else 0 end;
   opens:=ts+v.reading_seconds*1000;
   if a='rerun' then delete from rounds where id=v.round_id; end if;
   insert into rounds(room_id,number,id,opened_at,deadline_at) values(rid,n,gen_random_uuid(),opens,opens+v.answer_seconds*1000);
   update rooms set phase='PLAY',current_number=n where id=rid;
 elsif a='pause' and v.status in ('COUNTDOWN','QUESTION_OPEN') then
   update rounds set phase='PAUSED',closed_at=ts where id=v.round_id;
 elsif a='resume' and v.status='PAUSED' then
   update rounds set phase='TIMED',opened_at=opened_at+(ts-closed_at),deadline_at=deadline_at+(ts-closed_at),closed_at=null where id=v.round_id;
 elsif a='reveal' and v.status='QUESTION_LOCKED' then
   update rounds set phase='WINNER_REVEAL',closed_at=deadline_at where id=v.round_id;
 elsif a='explain' and v.status='WINNER_REVEAL' then
   update rounds set phase='ANSWER_EXPLANATION' where id=v.round_id;
 elsif (a='next' and v.status='ANSWER_EXPLANATION') or (a='skip' and v.status='VOID') then
   update rooms set phase=case when current_number=question_count then 'FINAL_RESULTS' else 'NEXT_ROUND' end where id=rid;
 elsif a='void' and v.status in ('COUNTDOWN','QUESTION_OPEN','QUESTION_LOCKED','WINNER_REVEAL','ANSWER_EXPLANATION') then
   -- Preserve original receipts for retries. Only the active round ID participates in scoring.
   update players p set correct=p.correct-1, elapsed=p.elapsed-t.response_time_ms,
      bonus=p.bonus-case when p.id=g.fastest_id then 2 else 0 end,
      wins=p.wins-case when p.id=g.winner_id then 1 else 0 end
   from attempts t join rounds g on g.id=t.round_id
   where t.round_id=v.round_id and t.participant_id=p.id and t.result in ('CORRECT','WON');
   update rounds set phase='VOID',winner_id=null,fastest_id=null,winning_time=null,winning_duration=null,
      submission_count=0,distributed=false,closed_at=ts where id=v.round_id;
 else return '{"error":"INVALID_TRANSITION"}';
 end if;
 update rooms set revision=revision+1 where id=rid;
 return '{"ok":true}';
end $$;

-- Only fixed game operations. The server credential is independent of all Supabase admin keys.
create function request_v1(secret text, op text, b jsonb) returns jsonb
 language plpgsql security definer set search_path=pg_catalog,studio_rush,pg_temp as $$
declare rid uuid; v studio_rush.live_rooms%rowtype; result_rows jsonb;
begin
 if not exists(select 1 from studio_rush.credential c where c.digest=sha256(convert_to(secret,'UTF8'))) then
   raise insufficient_privilege using message='Unauthorized game server';
 end if;
 rid:=(b->>'room')::uuid;
 case op
 when 'health' then perform 1 from studio_rush.live_rooms limit 1; return '{"schema":1}';
 when 'clean' then
   delete from rooms where expires_at<=now();
 when 'create' then
   insert into rooms(id,pin,projector_token,host_hash,allow_repeat,question_count,reading_seconds,answer_seconds)
    values(rid,b->>'pin',b->>'projector',b->>'hash',(b->>'repeat')::boolean,jsonb_array_length(b->'questions'),
      (b->>'reading')::int,(b->>'seconds')::int) on conflict(pin) do nothing;
   if not found then return '{"conflict":true}'; end if;
   insert into questions select rid,n,question from jsonb_array_elements(b->'questions') with ordinality q(question,n);
 when 'host' then
   return to_jsonb(exists(select 1 from rooms where id=rid and host_hash=b->>'hash' and expires_at>now()));
 when 'projector' then
   return to_jsonb(exists(select 1 from rooms where id=rid and projector_token=b->>'token' and expires_at>now()));
 when 'hosted' then
   select jsonb_agg(jsonb_build_object('room_id',id,'pin',pin,'status',status,'round_number',current_number) order by created_at desc)
     into result_rows from live_rooms where host_hash in (select jsonb_array_elements_text(b->'hashes'));
   return coalesce(result_rows,'[]'::jsonb);
 when 'lookup' then
   return (select jsonb_build_object('id',id,'phase',phase) from rooms where pin=b->>'pin' and expires_at>now());
 when 'join','actor','submit','touch' then return participate(rid,op,b->'items');
 when 'action' then return control(rid,b);
 when 'frame' then return frame(rid,b->>'role',(b->>'pid')::uuid);
 when 'revision' then return (select jsonb_build_object('state_version',state_version) from live_rooms where id=rid);
 when 'replace','kick','avatar' then
   perform 1 from rooms where id=rid for update;
   select * into v from live_rooms where id=rid;
   if not found or v.phase<>'LOBBY' then return '{"error":"LOBBY_CLOSED"}'; end if;
   if op='replace' then
     if (b->>'version')::bigint is distinct from v.state_version then return '{"error":"STATE_CHANGED"}'; end if;
     delete from questions where room_id=rid;
     insert into questions select rid,n,question from jsonb_array_elements(b->'questions') with ordinality q(question,n);
     update rooms set question_count=jsonb_array_length(b->'questions') where id=rid;
   else
     update players set removed=(op='kick'),avatar=coalesce((b->>'avatar')::int,avatar)
       where id=(b->>'pid')::uuid and room_id=rid and not removed;
     if not found then return '{"error":"REMOVED"}'; end if;
   end if;
   update rooms set revision=revision+1 where id=rid;
 when 'delete' then
   delete from rooms where id=rid and pin=b->>'pin';
   if not found then return '{"error":"CONFIRM_PIN"}'; end if;
 when 'distribute' then
   perform 1 from rooms where id=rid and phase='FINAL_RESULTS' and expires_at>now() for update;
   if not found then return '{"error":"NO_DISTRIBUTABLE_WIN"}'; end if;
   update rounds set distributed=(b->>'distributed')::boolean where room_id=rid and number=(b->>'number')::int and winner_id is not null;
   if not found then return '{"error":"NO_DISTRIBUTABLE_WIN"}'; end if;
   update rooms set revision=revision+1 where id=rid;
 when 'results' then
   if not exists(select 1 from rooms where id=rid and phase='FINAL_RESULTS' and expires_at>now()) then return '{"error":"FINAL_RESULTS_REQUIRED"}'; end if;
   select jsonb_agg(jsonb_build_object('room_id',rid,'round_number',g.number,'winner_participant_id',g.winner_id,
    'winner_display_name',p.name,'authoritative_submitted_at',g.winning_time,'response_duration_ms',g.winning_duration,
    'question_id',q.question->>'id','topic',q.question->>'topic',
    'outcome',case when g.phase='VOID' then 'VOID' when g.winner_id is null then 'NO_WINNER' else 'WINNER' end,
    'prize_distribution_status',case when g.winner_id is null then 'not_applicable' when g.distributed then 'distributed' else 'pending' end)
    order by g.number) into result_rows
   from rounds g left join players p on g.winner_id=p.id join questions q on q.room_id=g.room_id and q.number=g.number where g.room_id=rid;
   return coalesce(result_rows,'[]'::jsonb);
 else raise exception 'Invalid operation';
 end case;
 return '{"ok":true}';
end $$;

revoke all on all functions in schema studio_rush from public,anon,authenticated;
revoke all on all tables in schema studio_rush from public,anon,authenticated;
grant usage on schema studio_rush to anon;
grant execute on function studio_rush.request_v1(text,text,jsonb) to anon;
create function public.studio_rush_v1(secret text, op text, b jsonb) returns jsonb
 language sql security invoker set search_path='' as $$select studio_rush.request_v1(secret, op, b)$$;
revoke all on function public.studio_rush_v1(text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.studio_rush_v1(text,text,jsonb) to anon;
notify pgrst, 'reload schema';
