import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';

// Only Vercel functions read the distribution feed. Its cached body is encrypted;
// each listener still receives only its own receipt and the public scoreboard.
export function roomFeed(origin, secret, fetchFrame = fetch) {
  const key = createHash('sha256').update('studio-rush/room-feed/v1:').update(secret).digest();
  const ticket = room => createHmac('sha256', key).update(room).digest('hex');
  const local = new Map(), serving = new Map();
  const roomId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  return {
    async response(room, supplied, build) {
      if (!roomId.test(room) || supplied !== ticket(room)) return new Response(null, { status: 404 });
      let entry=serving.get(room);
      if (!entry || entry.until<=Date.now()) {
        if(serving.size>64)serving.clear();
        entry={until:Infinity,pending:build(room)};
        serving.set(room,entry);
        entry.pending.then(()=>{entry.until=Date.now()+350},()=>serving.delete(room));
      }
      const {state, players, sessions} = await entry.pending;
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(room));
      const encrypted = Buffer.concat([cipher.update(JSON.stringify([state, [...players], sessions])), cipher.final()]);
      return new Response(Buffer.concat([iv, cipher.getAuthTag(), encrypted]), {headers: {
        'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store',
        'Vercel-CDN-Cache-Control': 'public, s-maxage=1',
      }});
    },
    read(room) {
      const now = Date.now(), cached = local.get(room);
      if (cached?.expires > now) return cached.promise;
      if (local.size > 128) local.clear();
      const promise = (async () => {
        const res = await fetchFrame(new URL('/api/room-feed/'+room+'/'+ticket(room), origin), {
          redirect: 'error', signal: AbortSignal.timeout(6000)
        });
        if (!res.ok) throw new Error('Room distribution service returned '+res.status);
        const body = Buffer.from(await res.arrayBuffer());
        const decipher = createDecipheriv('aes-256-gcm', key, body.subarray(0,12));
        decipher.setAAD(Buffer.from(room));
        decipher.setAuthTag(body.subarray(12,28));
        const [state, members, sessions] = JSON.parse(Buffer.concat([decipher.update(body.subarray(28)),decipher.final()]).toString());
        return {state, players:new Map(members),...(sessions?{sessions}:{})};
      })();
      const entry={expires:Infinity,promise};
      local.set(room,entry);
      promise.then(()=>{entry.expires=Date.now()+650},()=>{});
      promise.catch(() => {if (local.get(room)?.promise === promise) local.delete(room)});
      return promise;
    },
  };
}
