// Server-only, scoped game credential. No database administrator key is needed.
export function studioDatabase(config, transport=fetch) {
  const {origin, publishable, secret}=JSON.parse(config);
  if(!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(origin) || !publishable || !secret || secret.length<40)
    throw new Error('Invalid studio database configuration');
  return gameOperations(async (op,b)=>{
    const response=await transport(origin+'/rest/v1/rpc/studio_rush_v1',{
      method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(9000),
      headers:{'Content-Type':'application/json',apikey:publishable},
      body:JSON.stringify({secret,op,b})
    });
    if(!response.ok){
      const error=await response.json().catch(()=>({}));
      throw new Error('Game database '+op+' failed ('+response.status+', '+String(error.code||'unknown').slice(0,12)+')');
    }
    return response.json();
  });
}

export function gameOperations(request,delays={}) {
  const queues=new Map();
  function checked(value) {
    const code=value?.error;
    if(!code)return value;
    const status=['ROOM_ACCESS_REQUIRED','REMOVED'].includes(code)?403:code==='ROOM_NOT_FOUND'?404:409;
    throw Object.assign(new Error(code),{status,code});
  }
  async function call(op,b={}) { return checked(await request(op,b)); }
  // Never batch different rooms together. Each item retains its own success/error.
  function batch(op,room,item) {
    const key=op+':'+room;
    return new Promise((resolve,reject)=>{
      let queue=queues.get(key);
      if(!queue){
        queue=[];
        queues.set(key,queue);
        setTimeout(async()=>{
          try{
            while(queue.length){
              const chunk=queue.splice(0,64);
              try{
                const result=await call(op,{room,items:chunk.map(x=>x.item)});
                if(!Array.isArray(result)||result.length!==chunk.length)throw new Error('Incomplete game batch');
                chunk.forEach(({resolve,reject},i)=>{
                  try{resolve(checked(result[i]))}catch(e){reject(e)}
                });
              }catch(e){for(const x of chunk)x.reject(e)}
            }
          }finally{queues.delete(key)}
        },delays[op]??(op==='submit'?4:8));
      }
      queue.push({item,resolve,reject});
    });
  }
  return {call,batch};
}
