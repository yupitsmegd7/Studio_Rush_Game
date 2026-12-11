import { createHash, randomBytes } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';

const flowCookie = '__Host-sr_login';
const sessionCookie = '__Host-sr_presenter';
const flowSeconds = 600;
const sessionSeconds = 8 * 60 * 60;
const token = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const cookie = (key, value, seconds, sameSite) =>
  `${key}=${value}; Path=/; Secure; HttpOnly; SameSite=${sameSite}; Max-Age=${seconds}`;

function readCookie(request, name) {
  const pair = (request.headers.get('cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(name + '='));
  const value = pair?.slice(name.length + 1);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

export function authSettings(env) {
  const origin = env.STUDIO_RUSH_ORIGIN || (env.VERCEL_PROJECT_PRODUCTION_URL && 'https://' + env.VERCEL_PROJECT_PRODUCTION_URL);
  const allowed = new Set((env.PRESENTER_EMAILS || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
  if (!origin || !allowed.size || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new Error('Configure the production origin, presenter emails and Google OAuth client.');
  }
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin.replace(/\/$/, '')) throw new Error('Use an HTTPS origin for STUDIO_RUSH_ORIGIN.');
  return { origin: url.origin, allowed, clientId: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET };
}

export function googleProvider(settings) {
  const redirectUri = settings.origin + '/auth/callback';
  const client = new OAuth2Client({ clientId: settings.clientId, clientSecret: settings.secret, redirectUri });
  return {
    async begin(state, nonce) {
      const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
      const url = client.generateAuthUrl({
        scope: ['openid', 'email'], prompt: 'select_account', state, nonce,
        code_challenge: codeChallenge, code_challenge_method: 'S256',
      });
      return { verifier: codeVerifier, url };
    },
    async identity(code, verifier, nonce) {
      const { tokens } = await client.getToken({ code, codeVerifier: verifier, redirect_uri: redirectUri });
      if (!tokens.id_token) return null;
      const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: settings.clientId });
      const user = ticket.getPayload();
      if (!user?.sub || user.nonce !== nonce || user.email_verified !== true || !user.email) return null;
      // Google is authoritative for Gmail and for accounts in a hosted Workspace domain.
      if (!user.email.toLowerCase().endsWith('@gmail.com') && !user.hd) return null;
      return { subject: user.sub, email: user.email.trim().toLowerCase() };
    },
  };
}

function redirect(location, ...cookies) {
  const headers = new Headers({ location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(null, { status: 303, headers });
}

function denied() {
  return new Response('Presenter sign-in was not completed. Return to /presenter and sign in with an approved organiser account.', {
    status: 403, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8', 'referrer-policy': 'no-referrer' },
  });
}

export function presenterAuth(client, settings, provider = googleProvider(settings)) {
  const execute = (sql, ...args) => client.execute({ sql, args });
  return {
    async login(request) {
      if (new URL(request.url).origin !== settings.origin) return redirect(settings.origin + '/auth/login');
      const browser = token(), state = token(), nonce = token();
      const { verifier, url } = await provider.begin(state, nonce);
      const now = Date.now();
      await client.batch([
        { sql: 'DELETE FROM presenter_login_attempts WHERE expires_at <= ?', args: [now] },
        { sql: 'DELETE FROM presenter_sessions WHERE expires_at <= ?', args: [now] },
        { sql: 'INSERT INTO presenter_login_attempts VALUES (?, ?, ?, ?, ?)', args: [digest(browser), state, nonce, verifier, now + flowSeconds * 1000] },
      ], 'write');
      return redirect(url, cookie(flowCookie, browser, flowSeconds, 'Lax'));
    },
    async callback(request) {
      const url = new URL(request.url);
      const browser = readCookie(request, flowCookie), state = url.searchParams.get('state'), code = url.searchParams.get('code');
      if (url.origin !== settings.origin || !browser || !state || !code) return denied();
      const { rows: [flow] } = await execute(
        'DELETE FROM presenter_login_attempts WHERE browser_hash = ? AND state = ? AND expires_at > ? RETURNING nonce, verifier',
        digest(browser), state, Date.now(),
      );
      if (!flow) return denied();
      let user;
      try { user = await provider.identity(code, flow.verifier, flow.nonce); }
      catch { return denied(); }
      if (!user || !settings.allowed.has(user.email)) return denied();
      const session = token();
      await execute('INSERT INTO presenter_sessions VALUES (?, ?, ?, ?)', digest(session), user.subject, user.email, Date.now() + sessionSeconds * 1000);
      return redirect('/presenter', cookie(flowCookie, '', 0, 'Lax'), cookie(sessionCookie, session, sessionSeconds, 'Lax'));
    },
    async identity(request) {
      const session = readCookie(request, sessionCookie);
      if (!session) return null;
      const { rows: [user] } = await execute('SELECT subject, email FROM presenter_sessions WHERE token_hash = ? AND expires_at > ?', digest(session), Date.now());
      return user && settings.allowed.has(user.email) ? user : null;
    },
    async logout(request) {
      if (request.headers.get('origin') !== settings.origin || new URL(request.url).origin !== settings.origin) return denied();
      const session = readCookie(request, sessionCookie);
      if (session) await execute('DELETE FROM presenter_sessions WHERE token_hash = ?', digest(session));
      return redirect('/presenter', cookie(sessionCookie, '', 0, 'Lax'));
    },
  };
}
