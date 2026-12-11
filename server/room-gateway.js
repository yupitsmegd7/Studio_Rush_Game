export const STUDIO_RUSH_ORIGIN = 'https://studio-rush-kiit.gouravduttagd7.chatgpt.site';

const operations = new Map([
  ['join', 'POST'], ['avatar', 'POST'], ['submit', 'POST'],
  ['state', 'GET'], ['events', 'GET'], ['qr', 'GET']
]);
// Only the per-room player session may cross the origin boundary. Presenter
// authentication and identity headers are handled exclusively on the Sites host.
const playerCookie = /^sr_p_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}=[0-9a-f]{64}$/i;
const privateHeaders = {'cache-control': 'private, no-store, no-transform', 'x-content-type-options': 'nosniff'};

function errorResponse(status, error) {
  return Response.json({error}, {status, headers: privateHeaders});
}

export async function forwardRoomRequest(request, backendOrigin) {
  const url = new URL(request.url);
  // Vercel may present the matched path or the rewrite destination.
  const operation = url.pathname === '/api/room' ? url.searchParams.get('operation') :
    url.pathname === '/qr.svg' ? 'qr' : url.pathname.match(/^\/api\/([a-z]+)$/)?.[1];
  if (!operations.has(operation)) return errorResponse(404, 'NOT_FOUND');
  if (request.method !== operations.get(operation)) return errorResponse(405, 'METHOD_NOT_ALLOWED');

  const upstream = new URL(operation === 'qr' ? '/qr.svg' : '/api/' + operation, backendOrigin);
  const headers = new Headers();
  const init = {method: request.method, headers, redirect: 'manual', signal: request.signal};
  if (operation === 'qr') {
    upstream.searchParams.set('pin', url.searchParams.get('pin') || '');
  } else {
    const cookies = (request.headers.get('cookie') || '').split(';').map(value => value.trim()).filter(value => playerCookie.test(value));
    if (cookies.length) headers.set('cookie', cookies.join('; '));
  }
  if (operation === 'state' || operation === 'events') {
    if (url.searchParams.get('role') === 'host') return errorResponse(403, 'PRESENTER_REQUIRED');
    upstream.searchParams.set('room_id', url.searchParams.get('room_id') || '');
    const projector = url.searchParams.get('projector');
    upstream.searchParams.set('role', projector ? 'projector' : 'player');
    if (projector) upstream.searchParams.set('projector', projector);
    if (operation === 'events') headers.set('accept', 'text/event-stream');
  }
  if (request.method === 'POST') {
    const origin = request.headers.get('origin');
    if ((origin && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
      return errorResponse(403, 'ORIGIN_DENIED');
    }
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return errorResponse(415, 'JSON_REQUIRED');
    headers.set('origin', upstream.origin);
    headers.set('content-type', 'application/json');
    init.body = request.body;
    init.duplex = 'half';
  }
  let response;
  try {
    response = await fetch(upstream, init);
  } catch {
    return errorResponse(502, 'ROOM_SERVICE_UNAVAILABLE');
  }
  const type = response.headers.get('content-type') || '';
  if (response.status >= 300 && response.status < 400 || !/^(application\/json|text\/event-stream|image\/svg\+xml)(?:;|$)/i.test(type)) {
    await response.body?.cancel();
    return errorResponse(502, 'ROOM_SERVICE_UNAVAILABLE');
  }
  const outgoing = new Headers(privateHeaders);
  outgoing.set('content-type', type);
  if (operation === 'join' && response.ok) {
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';', 1)[0];
      if (playerCookie.test(pair)) outgoing.append('set-cookie', pair + '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=604800');
    }
  }
  return new Response(response.body, {status: response.status, headers: outgoing});
}
